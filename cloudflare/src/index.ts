/**
 * Cloudflare Worker entry point for LedgerBoard:
 * - GitHub OAuth with secure HttpOnly; Secure; SameSite=None session cookies
 * - Strict Origin verification on cookie-authenticated mutations & WebSocket upgrades
 * - D1 queries for users, sessions, teams, invites, and projects
 * - Routes project WebSockets to per-project SQLite Durable Objects
 */

export interface Env {
  DB: D1Database;
  PROJECT_DO: DurableObjectNamespace;
  ASSETS: Fetcher;
  APP_URL: string;
  GITHUB_CLIENT_ID: string;
  GITHUB_CLIENT_SECRET: string;
}

const SESSION_COOKIE = 'lb_session';

async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function getCookie(req: Request, name: string): string | null {
  const header = req.headers.get('Cookie') || '';
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

function isAllowedOrigin(req: Request, env: Env): boolean {
  const origin = req.headers.get('Origin');
  if (!origin) return false;
  try {
    return new URL(origin).origin === new URL(env.APP_URL).origin;
  } catch {
    return false;
  }
}

async function getSessionUser(req: Request, env: Env) {
  const token = getCookie(req, SESSION_COOKIE);
  if (!token) return null;
  const hash = await sha256Hex(token);
  const row = await env.DB.prepare(
    `SELECT u.id, u.email, u.name, u.avatar_url, s.expires_at
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? LIMIT 1`,
  )
    .bind(hash)
    .first<{ id: string; email: string; name: string; avatar_url: string | null; expires_at: number }>();
  if (!row || row.expires_at <= Date.now()) return null;
  return row;
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);

    // WebSocket upgrade routed to per-project Durable Object
    const wsMatch = /^\/ws\/projects\/([^/]+)$/.exec(url.pathname);
    if (wsMatch) {
      if (!isAllowedOrigin(req, env)) {
        return new Response('Forbidden origin', { status: 403 });
      }
      const user = await getSessionUser(req, env);
      if (!user) return new Response('Unauthorized', { status: 401 });

      const projectId = decodeURIComponent(wsMatch[1]);
      const membership = await env.DB.prepare(
        `SELECT tm.role FROM projects p
         JOIN team_members tm ON tm.team_id = p.team_id
         WHERE p.id = ? AND tm.user_id = ? LIMIT 1`,
      )
        .bind(projectId, user.id)
        .first<{ role: 'owner' | 'member' | 'viewer' }>();
      if (!membership) return new Response('Forbidden', { status: 403 });

      const doId = env.PROJECT_DO.idFromName(projectId);
      const stub = env.PROJECT_DO.get(doId);
      const headers = new Headers(req.headers);
      headers.set('X-User-Id', user.id);
      headers.set('X-User-Name', user.name);
      headers.set('X-User-Role', membership.role);
      return stub.fetch(new Request(req.url, { headers }));
    }

    // Member removal disconnects active WebSockets across all team projects
    const removeMatch = /^\/api\/teams\/([^/]+)\/members\/([^/]+)$/.exec(url.pathname);
    if (removeMatch && req.method === 'DELETE') {
      if (!isAllowedOrigin(req, env)) return Response.json({ error: 'Forbidden origin' }, { status: 403 });
      const user = await getSessionUser(req, env);
      if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

      const [, teamId, targetUserId] = removeMatch;
      const actor = await env.DB.prepare('SELECT role FROM team_members WHERE team_id = ? AND user_id = ?')
        .bind(teamId, user.id)
        .first<{ role: string }>();
      if (actor?.role !== 'owner' && user.id !== targetUserId) {
        return Response.json({ error: 'Forbidden' }, { status: 403 });
      }

      await env.DB.prepare('DELETE FROM team_members WHERE team_id = ? AND user_id = ?')
        .bind(teamId, targetUserId)
        .run();

      const projects = await env.DB.prepare('SELECT id FROM projects WHERE team_id = ?')
        .bind(teamId)
        .all<{ id: string }>();
      await Promise.all(
        projects.results.map((p) =>
          env.PROJECT_DO.get(env.PROJECT_DO.idFromName(p.id)).fetch('https://internal/internal/disconnect', {
            method: 'POST',
            body: JSON.stringify({ userId: targetUserId, reason: 'Removed from team' }),
          }),
        ),
      );
      return Response.json({ ok: true });
    }

    // Serve built React SPA assets for all non-API routes
    return env.ASSETS.fetch(req);
  },
};
