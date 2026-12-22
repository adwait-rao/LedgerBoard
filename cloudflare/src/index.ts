import type { ProjectSummary, Role, Team, TeamInvite, TeamMember, User } from '../../shared/types';
import {
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
  STATE_COOKIE_NAME,
  STATE_TTL_MS,
  buildCookie,
  hashPassword,
  makeId,
  parseCookies,
  randomHex,
  renderOAuthCallbackHtml,
  sha256Hex,
  timingSafeEqualStr,
  verifyPassword,
} from './crypto';
import type { Env } from './env';
export { ProjectDO } from './project-do';

const GITHUB_AUTHORIZE_URL = 'https://github.com/login/oauth/authorize';
const GITHUB_TOKEN_URL = 'https://github.com/login/oauth/access_token';

function getOriginBase(req: Request, env: Env): string {
  const configured = (env.APP_URL || '').trim();
  if (configured && /^https?:\/\//i.test(configured)) {
    return new URL(configured).origin;
  }
  return new URL(req.url).origin;
}

function isHttpsRequest(req: Request, env: Env): boolean {
  return getOriginBase(req, env).startsWith('https://');
}

function isAllowedOrigin(req: Request, env: Env): boolean {
  const originHeader = req.headers.get('Origin');
  if (!originHeader) return false;
  try {
    return new URL(originHeader).origin === getOriginBase(req, env);
  } catch {
    return false;
  }
}

function json(data: unknown, status = 200, extraHeaders?: Record<string, string | string[]>): Response {
  const headers = new Headers({ 'Content-Type': 'application/json; charset=utf-8' });
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      if (Array.isArray(v)) {
        for (const item of v) headers.append(k, item);
      } else {
        headers.set(k, v);
      }
    }
  }
  return new Response(JSON.stringify(data), { status, headers });
}

function html(body: string, status = 200, setCookies: string[] = []): Response {
  const headers = new Headers({ 'Content-Type': 'text/html; charset=utf-8' });
  for (const c of setCookies) headers.append('Set-Cookie', c);
  return new Response(body, { status, headers });
}

interface UserRow {
  id: string;
  email: string;
  name: string;
  avatar_url: string | null;
  provider: string;
  password_hash: string | null;
  created_at: string;
}

function mapUser(r: UserRow): User {
  return {
    id: r.id,
    email: r.email,
    name: r.name,
    avatarUrl: r.avatar_url,
    provider: r.provider === 'github' ? 'github' : 'email',
    createdAt: r.created_at,
  };
}

async function getSessionUser(req: Request, env: Env): Promise<User | null> {
  const cookies = parseCookies(req.headers.get('Cookie'));
  const rawToken = cookies[SESSION_COOKIE_NAME];
  if (!rawToken) return null;
  const tokenHash = await sha256Hex(rawToken);
  const row = await env.DB.prepare(
    `SELECT u.id, u.email, u.name, u.avatar_url, u.provider, u.password_hash, u.created_at, s.expires_at
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? LIMIT 1`,
  )
    .bind(tokenHash)
    .first<UserRow & { expires_at: number }>();
  if (!row) return null;
  if (row.expires_at <= Date.now()) {
    await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
    return null;
  }
  return mapUser(row);
}

async function createSessionCookie(userId: string, req: Request, env: Env): Promise<string> {
  const rawToken = randomHex(32);
  const tokenHash = await sha256Hex(rawToken);
  const now = Date.now();
  await env.DB.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(now).run();
  await env.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .bind(tokenHash, userId, now + SESSION_TTL_MS, new Date(now).toISOString())
    .run();

  return buildCookie(SESSION_COOKIE_NAME, rawToken, {
    maxAgeSeconds: Math.floor(SESSION_TTL_MS / 1000),
    path: '/',
    secure: isHttpsRequest(req, env),
  });
}

async function initProjectDO(
  env: Env,
  projectId: string,
  keyPrefix: string,
  seedOwner?: { id: string; name: string },
) {
  const stub = env.PROJECT_DO.get(env.PROJECT_DO.idFromName(projectId));
  await stub.fetch('https://internal/internal/init', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectId, keyPrefix, seedOwner }),
  });
}

async function ensurePersonalWorkspace(env: Env, user: User) {
  const existing = await env.DB.prepare('SELECT team_id FROM team_members WHERE user_id = ? LIMIT 1')
    .bind(user.id)
    .first<{ team_id: string }>();
  if (existing) return;

  const now = new Date().toISOString();
  const teamId = makeId('team');
  const firstWord = user.name.trim().split(/\s+/)[0] || 'My';
  const projectId = makeId('proj');

  await env.DB.batch([
    env.DB.prepare('INSERT INTO teams (id, name, is_personal, created_by, created_at) VALUES (?, ?, 1, ?, ?)').bind(
      teamId,
      `${firstWord}'s Workspace`,
      user.id,
      now,
    ),
    env.DB.prepare('INSERT INTO team_members (team_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)').bind(
      teamId,
      user.id,
      'owner',
      now,
    ),
    env.DB.prepare('INSERT INTO projects (id, team_id, name, key_prefix, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(
      projectId,
      teamId,
      'Core App',
      'APP',
      user.id,
      now,
    ),
  ]);

  await initProjectDO(env, projectId, 'APP', { id: user.id, name: user.name });
}

async function getTeamRole(env: Env, userId: string, teamId: string): Promise<Role | null> {
  const row = await env.DB.prepare('SELECT role FROM team_members WHERE user_id = ? AND team_id = ? LIMIT 1')
    .bind(userId, teamId)
    .first<{ role: Role }>();
  return row?.role || null;
}

async function getProjectRole(
  env: Env,
  userId: string,
  projectId: string,
): Promise<{ role: Role; teamId: string; keyPrefix: string } | null> {
  const row = await env.DB.prepare(
    `SELECT tm.role, p.team_id, p.key_prefix
     FROM projects p JOIN team_members tm ON tm.team_id = p.team_id
     WHERE p.id = ? AND tm.user_id = ? LIMIT 1`,
  )
    .bind(projectId, userId)
    .first<{ role: Role; team_id: string; key_prefix: string }>();
  if (!row) return null;
  return { role: row.role, teamId: row.team_id, keyPrefix: row.key_prefix };
}

async function fanoutTeamRefresh(env: Env, teamId: string, disconnectUserId?: string) {
  const projects = await env.DB.prepare('SELECT id FROM projects WHERE team_id = ?')
    .bind(teamId)
    .all<{ id: string }>();
  await Promise.all(
    projects.results.map((p) => {
      const stub = env.PROJECT_DO.get(env.PROJECT_DO.idFromName(p.id));
      if (disconnectUserId) {
        return stub.fetch('https://internal/internal/disconnect', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ userId: disconnectUserId, reason: 'Removed from team' }),
        });
      }
      return stub.fetch('https://internal/internal/refresh', { method: 'POST' });
    }),
  );
}

async function readJson<T>(req: Request): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    return {} as T;
  }
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const { pathname } = url;
    const method = req.method.toUpperCase();
    const originBase = getOriginBase(req, env);
    const redirectUri = `${originBase}/auth/callback`;
    const secureCookie = isHttpsRequest(req, env);

    // ---------- WebSocket upgrade ----------
    const wsMatch = /^\/ws\/projects\/([^/]+)$/.exec(pathname);
    if (wsMatch) {
      if (!isAllowedOrigin(req, env)) return new Response('Forbidden origin', { status: 403 });
      const user = await getSessionUser(req, env);
      if (!user) return new Response('Unauthorized', { status: 401 });

      const projectId = decodeURIComponent(wsMatch[1]);
      const membership = await getProjectRole(env, user.id, projectId);
      if (!membership) return new Response('Forbidden', { status: 403 });

      const stub = env.PROJECT_DO.get(env.PROJECT_DO.idFromName(projectId));
      const headers = new Headers(req.headers);
      headers.set('X-Project-Id', projectId);
      headers.set('X-Key-Prefix', membership.keyPrefix);
      headers.set('X-User-Id', user.id);
      headers.set('X-User-Name', user.name);
      headers.set('X-User-Role', membership.role);
      return stub.fetch(new Request(req.url, { headers }));
    }

    // ---------- Auth endpoints ----------
    if (pathname === '/api/auth/config' && method === 'GET') {
      return json({
        githubConfigured: Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET),
        redirectUri,
      });
    }

    if (pathname === '/api/auth/url' && method === 'GET') {
      if (!env.GITHUB_CLIENT_ID) {
        return json({ error: 'GITHUB_CLIENT_ID secret is not configured.' }, 500);
      }
      const state = randomHex(32);
      const nonce = randomHex(32);
      const now = Date.now();
      await env.DB.prepare('DELETE FROM oauth_states WHERE expires_at <= ?').bind(now).run();
      await env.DB.prepare('INSERT INTO oauth_states (state_hash, nonce_hash, expires_at) VALUES (?, ?, ?)')
        .bind(await sha256Hex(state), await sha256Hex(nonce), now + STATE_TTL_MS)
        .run();

      const params = new URLSearchParams({
        client_id: env.GITHUB_CLIENT_ID,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: 'read:user user:email',
        state,
      });
      const nonceCookie = buildCookie(STATE_COOKIE_NAME, nonce, {
        maxAgeSeconds: 600,
        path: '/auth/callback',
        secure: secureCookie,
      });
      return json({ url: `${GITHUB_AUTHORIZE_URL}?${params.toString()}` }, 200, {
        'Set-Cookie': nonceCookie,
      });
    }

    if ((pathname === '/auth/callback' || pathname === '/auth/callback/') && method === 'GET') {
      const clearStateCookie = buildCookie(STATE_COOKIE_NAME, '', {
        maxAgeSeconds: 0,
        path: '/auth/callback',
        secure: secureCookie,
      });
      const error = url.searchParams.get('error');
      const code = url.searchParams.get('code');
      const state = url.searchParams.get('state');
      const cookies = parseCookies(req.headers.get('Cookie'));
      const stateNonce = cookies[STATE_COOKIE_NAME];

      if (error || !code || !state || !stateNonce) {
        return html(renderOAuthCallbackHtml(false, error || 'Invalid OAuth callback.'), 400, [
          clearStateCookie,
        ]);
      }

      const stateHash = await sha256Hex(state);
      const pending = await env.DB.prepare(
        'SELECT nonce_hash, expires_at FROM oauth_states WHERE state_hash = ? LIMIT 1',
      )
        .bind(stateHash)
        .first<{ nonce_hash: string; expires_at: number }>();
      await env.DB.prepare('DELETE FROM oauth_states WHERE state_hash = ?').bind(stateHash).run();

      const nonceHash = await sha256Hex(stateNonce);
      if (!pending || pending.expires_at <= Date.now() || !timingSafeEqualStr(pending.nonce_hash, nonceHash)) {
        return html(renderOAuthCallbackHtml(false, 'Invalid or expired OAuth state.'), 400, [
          clearStateCookie,
        ]);
      }

      try {
        const tokenResp = await fetch(GITHUB_TOKEN_URL, {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: new URLSearchParams({
            client_id: env.GITHUB_CLIENT_ID || '',
            client_secret: env.GITHUB_CLIENT_SECRET || '',
            code,
            redirect_uri: redirectUri,
          }),
        });
        const tokenData = (await tokenResp.json()) as { access_token?: string; error_description?: string; error?: string };
        if (!tokenResp.ok || !tokenData.access_token) {
          throw new Error(tokenData.error_description || tokenData.error || 'Token exchange failed');
        }

        const ghHeaders = {
          Authorization: `Bearer ${tokenData.access_token}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': 'LedgerBoard',
        };
        const ghUserResp = await fetch('https://api.github.com/user', { headers: ghHeaders });
        if (!ghUserResp.ok) throw new Error('Failed to fetch GitHub profile');
        const ghUser = (await ghUserResp.json()) as {
          id: number;
          login: string;
          name?: string | null;
          email?: string | null;
          avatar_url?: string | null;
        };

        let email = ghUser.email || '';
        if (!email) {
          const emailsResp = await fetch('https://api.github.com/user/emails', { headers: ghHeaders });
          if (emailsResp.ok) {
            const emails = (await emailsResp.json()) as Array<{
              email: string;
              primary: boolean;
              verified: boolean;
            }>;
            email =
              emails.find((e) => e.primary && e.verified)?.email ||
              emails.find((e) => e.verified)?.email ||
              emails[0]?.email ||
              '';
          }
        }
        if (!email) email = `${ghUser.login}@users.noreply.github.com`;
        const normEmail = email.trim().toLowerCase();
        const displayName = ghUser.name || ghUser.login;
        const now = new Date().toISOString();

        const existing = await env.DB.prepare(
          'SELECT * FROM users WHERE email = ? OR (provider = ? AND provider_id = ?) LIMIT 1',
        )
          .bind(normEmail, 'github', String(ghUser.id))
          .first<UserRow>();

        let user: User;
        if (existing) {
          await env.DB.prepare(
            'UPDATE users SET name = ?, avatar_url = ?, provider = ?, provider_id = ? WHERE id = ?',
          )
            .bind(displayName, ghUser.avatar_url || null, 'github', String(ghUser.id), existing.id)
            .run();
          user = {
            ...mapUser(existing),
            name: displayName,
            avatarUrl: ghUser.avatar_url || null,
            provider: 'github',
          };
        } else {
          const id = makeId('usr');
          await env.DB.prepare(
            'INSERT INTO users (id, email, name, avatar_url, provider, provider_id, password_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?)',
          )
            .bind(id, normEmail, displayName, ghUser.avatar_url || null, 'github', String(ghUser.id), now)
            .run();
          user = { id, email: normEmail, name: displayName, avatarUrl: ghUser.avatar_url || null, provider: 'github', createdAt: now };
        }

        await ensurePersonalWorkspace(env, user);
        const sessionCookie = await createSessionCookie(user.id, req, env);
        return html(renderOAuthCallbackHtml(true), 200, [clearStateCookie, sessionCookie]);
      } catch {
        return html(renderOAuthCallbackHtml(false, 'GitHub sign-in failed. Please try again.'), 500, [
          clearStateCookie,
        ]);
      }
    }

    if (pathname === '/api/auth/status' && method === 'GET') {
      const user = await getSessionUser(req, env);
      return json({ connected: Boolean(user) });
    }

    if (pathname === '/api/auth/register' && method === 'POST') {
      if (!isAllowedOrigin(req, env)) return json({ error: 'Forbidden request origin.' }, 403);
      const body = await readJson<{ name?: string; email?: string; password?: string }>(req);
      const email = String(body.email || '').trim().toLowerCase();
      const name = String(body.name || '').trim();
      const password = String(body.password || '');

      if (!email || !email.includes('@') || email.length > 200) return json({ error: 'Enter a valid email address.' }, 400);
      if (!name || name.length > 100) return json({ error: 'Enter your display name.' }, 400);
      if (password.length < 8) return json({ error: 'Password must be at least 8 characters.' }, 400);

      const exists = await env.DB.prepare('SELECT id FROM users WHERE email = ? LIMIT 1').bind(email).first();
      if (exists) return json({ error: 'An account with this email already exists. Sign in instead.' }, 400);

      const id = makeId('usr');
      const now = new Date().toISOString();
      const pwHash = await hashPassword(password);
      await env.DB.prepare(
        'INSERT INTO users (id, email, name, avatar_url, provider, provider_id, password_hash, created_at) VALUES (?, ?, ?, NULL, ?, NULL, ?, ?)',
      )
        .bind(id, email, name, 'email', pwHash, now)
        .run();

      const user: User = { id, email, name, avatarUrl: null, provider: 'email', createdAt: now };
      await ensurePersonalWorkspace(env, user);
      const sessionCookie = await createSessionCookie(id, req, env);
      return json({ user }, 201, { 'Set-Cookie': sessionCookie });
    }

    if (pathname === '/api/auth/login' && method === 'POST') {
      if (!isAllowedOrigin(req, env)) return json({ error: 'Forbidden request origin.' }, 403);
      const body = await readJson<{ email?: string; password?: string }>(req);
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      if (!email || !password) return json({ error: 'Email and password are required.' }, 400);

      const row = await env.DB.prepare('SELECT * FROM users WHERE email = ? LIMIT 1')
        .bind(email)
        .first<UserRow>();
      if (!row || !row.password_hash) return json({ error: 'Invalid email or password.' }, 401);
      const ok = await verifyPassword(password, row.password_hash);
      if (!ok) return json({ error: 'Invalid email or password.' }, 401);

      const sessionCookie = await createSessionCookie(row.id, req, env);
      return json({ user: mapUser(row) }, 200, { 'Set-Cookie': sessionCookie });
    }

    if (pathname === '/api/auth/logout' && method === 'POST') {
      if (!isAllowedOrigin(req, env)) return json({ error: 'Forbidden request origin.' }, 403);
      const cookies = parseCookies(req.headers.get('Cookie'));
      const rawToken = cookies[SESSION_COOKIE_NAME];
      if (rawToken) {
        await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256Hex(rawToken)).run();
      }
      const clear = buildCookie(SESSION_COOKIE_NAME, '', {
        maxAgeSeconds: 0,
        path: '/',
        secure: secureCookie,
      });
      return json({ ok: true }, 200, { 'Set-Cookie': clear });
    }

    if (pathname === '/api/auth/me' && method === 'GET') {
      const user = await getSessionUser(req, env);
      if (!user) return json({ error: 'Not authenticated' }, 401);

      const teamRows = await env.DB.prepare(
        `SELECT t.id, t.name, t.is_personal, t.created_at, tm.role,
                (SELECT COUNT(*) FROM team_members tm2 WHERE tm2.team_id = t.id) AS member_count
         FROM teams t JOIN team_members tm ON tm.team_id = t.id
         WHERE tm.user_id = ?
         ORDER BY t.is_personal DESC, t.created_at ASC`,
      )
        .bind(user.id)
        .all<{ id: string; name: string; is_personal: number; created_at: string; role: Role; member_count: number }>();

      const projectRows = await env.DB.prepare(
        `SELECT p.id, p.team_id, p.name, p.key_prefix, p.created_at, t.name AS team_name, tm.role
         FROM projects p
         JOIN teams t ON t.id = p.team_id
         JOIN team_members tm ON tm.team_id = p.team_id
         WHERE tm.user_id = ?
         ORDER BY p.created_at ASC`,
      )
        .bind(user.id)
        .all<{ id: string; team_id: string; name: string; key_prefix: string; created_at: string; team_name: string; role: Role }>();

      const inviteRows = await env.DB.prepare(
        `SELECT i.id, i.team_id, i.email, i.role, i.token, i.invited_by, i.created_at, u.name AS invited_by_name, t.name AS team_name
         FROM team_invites i
         JOIN users u ON u.id = i.invited_by
         JOIN teams t ON t.id = i.team_id
         WHERE i.email = ? AND i.accepted_at IS NULL
         ORDER BY i.created_at DESC`,
      )
        .bind(user.email.toLowerCase())
        .all<{
          id: string; team_id: string; email: string; role: Role; token: string;
          invited_by: string; created_at: string; invited_by_name: string; team_name: string;
        }>();

      const teams: Team[] = teamRows.results.map((r) => ({
        id: r.id, name: r.name, role: r.role, memberCount: Number(r.member_count),
        isPersonal: Number(r.is_personal) === 1, createdAt: r.created_at,
      }));
      const projects: ProjectSummary[] = projectRows.results.map((r) => ({
        id: r.id, teamId: r.team_id, teamName: r.team_name, name: r.name,
        keyPrefix: r.key_prefix, role: r.role, createdAt: r.created_at,
      }));
      const pendingInvites = inviteRows.results.map((r) => ({
        id: r.id, teamId: r.team_id, teamName: r.team_name, email: r.email,
        role: r.role, token: r.token, invitedBy: r.invited_by,
        invitedByName: r.invited_by_name, createdAt: r.created_at, acceptedAt: null,
      }));

      return json({ user, teams, projects, pendingInvites });
    }

    // ---------- Teams & Projects Endpoints ----------
    const teamDetailsMatch = /^\/api\/teams\/([^/]+)\/details$/.exec(pathname);
    if (teamDetailsMatch && method === 'GET') {
      const user = await getSessionUser(req, env);
      if (!user) return json({ error: 'Not authenticated' }, 401);
      const teamId = decodeURIComponent(teamDetailsMatch[1]);
      const role = await getTeamRole(env, user.id, teamId);
      if (!role) return json({ error: 'Not a member of this team.' }, 403);

      const memberRows = await env.DB.prepare(
        `SELECT u.id AS user_id, u.name, u.email, u.avatar_url, tm.role, tm.joined_at
         FROM team_members tm JOIN users u ON u.id = tm.user_id
         WHERE tm.team_id = ?
         ORDER BY CASE tm.role WHEN 'owner' THEN 0 WHEN 'member' THEN 1 ELSE 2 END, tm.joined_at ASC`,
      )
        .bind(teamId)
        .all<{ user_id: string; name: string; email: string; avatar_url: string | null; role: Role; joined_at: string }>();

      const members: TeamMember[] = memberRows.results.map((r) => ({
        userId: r.user_id, name: r.name, email: r.email, avatarUrl: r.avatar_url, role: r.role, joinedAt: r.joined_at,
      }));

      let invites: TeamInvite[] = [];
      if (role === 'owner') {
        const invRows = await env.DB.prepare(
          `SELECT i.id, i.team_id, i.email, i.role, i.token, i.invited_by, i.created_at, u.name AS invited_by_name
           FROM team_invites i JOIN users u ON u.id = i.invited_by
           WHERE i.team_id = ? AND i.accepted_at IS NULL
           ORDER BY i.created_at DESC`,
        )
          .bind(teamId)
          .all<{
            id: string; team_id: string; email: string; role: Role; token: string;
            invited_by: string; created_at: string; invited_by_name: string;
          }>();
        invites = invRows.results.map((r) => ({
          id: r.id, teamId: r.team_id, email: r.email, role: r.role, token: r.token,
          invitedBy: r.invited_by, invitedByName: r.invited_by_name, createdAt: r.created_at, acceptedAt: null,
        }));
      }

      return json({ teamId, myRole: role, members, invites });
    }

    if (pathname === '/api/teams' && method === 'POST') {
      if (!isAllowedOrigin(req, env)) return json({ error: 'Forbidden request origin.' }, 403);
      const user = await getSessionUser(req, env);
      if (!user) return json({ error: 'Not authenticated' }, 401);
      const body = await readJson<{ name?: string }>(req);
      const name = String(body.name || '').trim();
      if (!name || name.length > 80) return json({ error: 'Team name must be 1–80 characters.' }, 400);

      const id = makeId('team');
      const now = new Date().toISOString();
      await env.DB.batch([
        env.DB.prepare('INSERT INTO teams (id, name, is_personal, created_by, created_at) VALUES (?, ?, 0, ?, ?)').bind(id, name, user.id, now),
        env.DB.prepare('INSERT INTO team_members (team_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)').bind(id, user.id, 'owner', now),
      ]);
      const team: Team = { id, name, role: 'owner', memberCount: 1, isPersonal: false, createdAt: now };
      return json({ team }, 201);
    }

    const teamDeleteMatch = /^\/api\/teams\/([^/]+)$/.exec(pathname);
    if (teamDeleteMatch && method === 'DELETE') {
      if (!isAllowedOrigin(req, env)) return json({ error: 'Forbidden request origin.' }, 403);
      const user = await getSessionUser(req, env);
      if (!user) return json({ error: 'Not authenticated' }, 401);
      const teamId = decodeURIComponent(teamDeleteMatch[1]);
      const teamRow = await env.DB.prepare('SELECT id FROM teams WHERE id = ? LIMIT 1')
        .bind(teamId)
        .first<{ id: string }>();
      if (!teamRow) return json({ error: 'Team not found.' }, 404);
      if ((await getTeamRole(env, user.id, teamId)) !== 'owner') {
        return json({ error: 'Only team owners can delete teams.' }, 403);
      }
      const projRows = await env.DB.prepare('SELECT id FROM projects WHERE team_id = ?')
        .bind(teamId)
        .all<{ id: string }>();
      await env.DB.prepare('DELETE FROM teams WHERE id = ?').bind(teamId).run();
      await Promise.all(
        projRows.results.map(async (p) => {
          const stub = env.PROJECT_DO.get(env.PROJECT_DO.idFromName(p.id));
          await stub.fetch('https://internal/internal/destroy', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ reason: 'Team deleted' }),
          });
        }),
      );
      return json({ ok: true });
    }

    const inviteMatch = /^\/api\/teams\/([^/]+)\/invites$/.exec(pathname);
    if (inviteMatch && method === 'POST') {
      if (!isAllowedOrigin(req, env)) return json({ error: 'Forbidden request origin.' }, 403);
      const user = await getSessionUser(req, env);
      if (!user) return json({ error: 'Not authenticated' }, 401);
      const teamId = decodeURIComponent(inviteMatch[1]);
      if ((await getTeamRole(env, user.id, teamId)) !== 'owner') {
        return json({ error: 'Only team owners can invite members.' }, 403);
      }

      const body = await readJson<{ email?: string; role?: Role }>(req);
      const email = String(body.email || '').trim().toLowerCase();
      const role = (body.role || 'member') as Role;
      if (!email || !email.includes('@')) return json({ error: 'Enter a valid email address.' }, 400);
      if (!['owner', 'member', 'viewer'].includes(role)) return json({ error: 'Invalid role.' }, 400);

      const existingMember = await env.DB.prepare(
        `SELECT tm.user_id FROM team_members tm JOIN users u ON u.id = tm.user_id
         WHERE tm.team_id = ? AND u.email = ? LIMIT 1`,
      )
        .bind(teamId, email)
        .first();
      if (existingMember) return json({ error: 'That person is already on this team.' }, 409);

      await env.DB.prepare('DELETE FROM team_invites WHERE team_id = ? AND email = ? AND accepted_at IS NULL')
        .bind(teamId, email)
        .run();

      const id = makeId('inv');
      const token = randomHex(20);
      const now = new Date().toISOString();
      await env.DB.prepare(
        'INSERT INTO team_invites (id, team_id, email, role, token, invited_by, created_at, accepted_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)',
      )
        .bind(id, teamId, email, role, token, user.id, now)
        .run();

      return json(
        {
          invite: {
            id, teamId, email, role, token, invitedBy: user.id, invitedByName: user.name, createdAt: now, acceptedAt: null,
          },
        },
        201,
      );
    }

    const revokeMatch = /^\/api\/teams\/([^/]+)\/invites\/([^/]+)\/revoke$/.exec(pathname);
    if (revokeMatch && method === 'POST') {
      if (!isAllowedOrigin(req, env)) return json({ error: 'Forbidden request origin.' }, 403);
      const user = await getSessionUser(req, env);
      if (!user) return json({ error: 'Not authenticated' }, 401);
      const teamId = decodeURIComponent(revokeMatch[1]);
      const inviteId = decodeURIComponent(revokeMatch[2]);
      if ((await getTeamRole(env, user.id, teamId)) !== 'owner') {
        return json({ error: 'Only team owners can revoke invites.' }, 403);
      }
      await env.DB.prepare('DELETE FROM team_invites WHERE id = ? AND team_id = ? AND accepted_at IS NULL')
        .bind(inviteId, teamId)
        .run();
      return json({ ok: true });
    }

    const acceptMatch = /^\/api\/invites\/([^/]+)\/accept$/.exec(pathname);
    if (acceptMatch && method === 'POST') {
      if (!isAllowedOrigin(req, env)) return json({ error: 'Forbidden request origin.' }, 403);
      const user = await getSessionUser(req, env);
      if (!user) return json({ error: 'Not authenticated' }, 401);
      const token = decodeURIComponent(acceptMatch[1]);
      const invite = await env.DB.prepare(
        'SELECT * FROM team_invites WHERE token = ? AND accepted_at IS NULL LIMIT 1',
      )
        .bind(token)
        .first<{ id: string; team_id: string; email: string; role: Role }>();
      if (!invite) return json({ error: 'Invite not found or already accepted.' }, 404);
      if (invite.email.toLowerCase() !== user.email.toLowerCase()) {
        return json({ error: `This invite is addressed to ${invite.email}. Sign in with that email to accept.` }, 403);
      }
      const now = new Date().toISOString();
      await env.DB.batch([
        env.DB.prepare('INSERT OR IGNORE INTO team_members (team_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)').bind(
          invite.team_id, user.id, invite.role, now,
        ),
        env.DB.prepare('UPDATE team_invites SET accepted_at = ? WHERE id = ?').bind(now, invite.id),
      ]);
      await fanoutTeamRefresh(env, invite.team_id);
      return json({ ok: true, teamId: invite.team_id, role: invite.role });
    }

    const memberMatch = /^\/api\/teams\/([^/]+)\/members\/([^/]+)$/.exec(pathname);
    if (memberMatch && method === 'PATCH') {
      if (!isAllowedOrigin(req, env)) return json({ error: 'Forbidden request origin.' }, 403);
      const user = await getSessionUser(req, env);
      if (!user) return json({ error: 'Not authenticated' }, 401);
      const teamId = decodeURIComponent(memberMatch[1]);
      const targetUserId = decodeURIComponent(memberMatch[2]);
      if ((await getTeamRole(env, user.id, teamId)) !== 'owner') {
        return json({ error: 'Only team owners can change member roles.' }, 403);
      }
      const body = await readJson<{ role?: Role }>(req);
      const nextRole = body.role as Role;
      if (!['owner', 'member', 'viewer'].includes(nextRole)) return json({ error: 'Invalid role.' }, 400);

      const targetRole = await getTeamRole(env, targetUserId, teamId);
      if (!targetRole) return json({ error: 'Member not found.' }, 404);
      if (targetRole === 'owner' && nextRole !== 'owner') {
        const owners = await env.DB.prepare("SELECT COUNT(*) AS cnt FROM team_members WHERE team_id = ? AND role = 'owner'")
          .bind(teamId)
          .first<{ cnt: number }>();
        if (Number(owners?.cnt || 0) <= 1) return json({ error: 'A team must have at least one owner.' }, 400);
      }

      await env.DB.prepare('UPDATE team_members SET role = ? WHERE team_id = ? AND user_id = ?')
        .bind(nextRole, teamId, targetUserId)
        .run();
      await fanoutTeamRefresh(env, teamId);
      return json({ ok: true });
    }

    if (memberMatch && method === 'DELETE') {
      if (!isAllowedOrigin(req, env)) return json({ error: 'Forbidden request origin.' }, 403);
      const user = await getSessionUser(req, env);
      if (!user) return json({ error: 'Not authenticated' }, 401);
      const teamId = decodeURIComponent(memberMatch[1]);
      const targetUserId = decodeURIComponent(memberMatch[2]);
      const actorRole = await getTeamRole(env, user.id, teamId);
      if (actorRole !== 'owner' && user.id !== targetUserId) {
        return json({ error: 'Only team owners can remove members.' }, 403);
      }
      const targetRole = await getTeamRole(env, targetUserId, teamId);
      if (!targetRole) return json({ error: 'Member not found.' }, 404);
      if (targetRole === 'owner') {
        const owners = await env.DB.prepare("SELECT COUNT(*) AS cnt FROM team_members WHERE team_id = ? AND role = 'owner'")
          .bind(teamId)
          .first<{ cnt: number }>();
        if (Number(owners?.cnt || 0) <= 1) return json({ error: 'Cannot remove the last owner from a team.' }, 400);
      }

      await env.DB.prepare('DELETE FROM team_members WHERE team_id = ? AND user_id = ?')
        .bind(teamId, targetUserId)
        .run();
      await fanoutTeamRefresh(env, teamId, targetUserId);
      return json({ ok: true });
    }

    if (pathname === '/api/projects' && method === 'POST') {
      if (!isAllowedOrigin(req, env)) return json({ error: 'Forbidden request origin.' }, 403);
      const user = await getSessionUser(req, env);
      if (!user) return json({ error: 'Not authenticated' }, 401);
      const body = await readJson<{ teamId?: string; name?: string; keyPrefix?: string }>(req);
      const teamId = String(body.teamId || '');
      const role = await getTeamRole(env, user.id, teamId);
      if (!role) return json({ error: 'Not a member of this team.' }, 403);
      if (role === 'viewer') return json({ error: 'Viewers cannot create projects.' }, 403);

      const name = String(body.name || '').trim();
      const keyPrefix = String(body.keyPrefix || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
      if (!name || name.length > 80) return json({ error: 'Project name is required (max 80 chars).' }, 400);
      if (keyPrefix.length < 2) return json({ error: 'Key prefix must be 2–6 letters or digits.' }, 400);

      const team = await env.DB.prepare('SELECT name FROM teams WHERE id = ? LIMIT 1').bind(teamId).first<{ name: string }>();
      if (!team) return json({ error: 'Team not found.' }, 404);

      const id = makeId('proj');
      const now = new Date().toISOString();
      await env.DB.prepare('INSERT INTO projects (id, team_id, name, key_prefix, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(id, teamId, name, keyPrefix, user.id, now)
        .run();
      await initProjectDO(env, id, keyPrefix);

      const project: ProjectSummary = { id, teamId, teamName: team.name, name, keyPrefix, role, createdAt: now };
      return json({ project }, 201);
    }

    const projectDeleteMatch = /^\/api\/projects\/([^/]+)$/.exec(pathname);
    if (projectDeleteMatch && method === 'DELETE') {
      if (!isAllowedOrigin(req, env)) return json({ error: 'Forbidden request origin.' }, 403);
      const user = await getSessionUser(req, env);
      if (!user) return json({ error: 'Not authenticated' }, 401);
      const projectId = decodeURIComponent(projectDeleteMatch[1]);
      const project = await env.DB.prepare('SELECT team_id FROM projects WHERE id = ? LIMIT 1')
        .bind(projectId)
        .first<{ team_id: string }>();
      if (!project) return json({ error: 'Project not found.' }, 404);
      if ((await getTeamRole(env, user.id, project.team_id)) !== 'owner') {
        return json({ error: 'Only team owners can delete projects.' }, 403);
      }
      await env.DB.prepare('DELETE FROM projects WHERE id = ?').bind(projectId).run();
      const stub = env.PROJECT_DO.get(env.PROJECT_DO.idFromName(projectId));
      await stub.fetch('https://internal/internal/destroy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'Project deleted' }),
      });
      return json({ ok: true });
    }

    const importMatch = /^\/api\/projects\/([^/]+)\/import-csv$/.exec(pathname);
    if (importMatch && method === 'POST') {
      if (!isAllowedOrigin(req, env)) return json({ error: 'Forbidden request origin.' }, 403);
      const user = await getSessionUser(req, env);
      if (!user) return json({ error: 'Not authenticated' }, 401);
      const projectId = decodeURIComponent(importMatch[1]);
      const membership = await getProjectRole(env, user.id, projectId);
      if (!membership) return json({ error: 'Not authorized to access this project.' }, 403);
      if (membership.role === 'viewer') {
        return json({ error: 'Viewers have read-only access and cannot import tickets.' }, 403);
      }
      const proj = await env.DB.prepare('SELECT key_prefix FROM projects WHERE id = ? LIMIT 1')
        .bind(projectId)
        .first<{ key_prefix: string }>();
      if (!proj) return json({ error: 'Project not found.' }, 404);

      const body = await readJson<{
        mode?: string;
        tickets?: unknown[];
        mutationId?: string;
      }>(req);
      const stub = env.PROJECT_DO.get(env.PROJECT_DO.idFromName(projectId));
      return stub.fetch('https://internal/internal/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId,
          keyPrefix: proj.key_prefix,
          actor: { id: user.id, name: user.name },
          role: membership.role,
          mode: body.mode,
          tickets: Array.isArray(body.tickets) ? body.tickets : [],
          mutationId: body.mutationId,
        }),
      });
    }

    const snapMatch = /^\/api\/projects\/([^/]+)\/snapshot$/.exec(pathname);
    if (snapMatch && method === 'GET') {
      const user = await getSessionUser(req, env);
      if (!user) return json({ error: 'Not authenticated' }, 401);
      const projectId = decodeURIComponent(snapMatch[1]);
      const membership = await getProjectRole(env, user.id, projectId);
      if (!membership) return json({ error: 'Not authorized to access this project.' }, 403);

      const stub = env.PROJECT_DO.get(env.PROJECT_DO.idFromName(projectId));
      return stub.fetch(
        `https://internal/internal/snapshot?projectId=${encodeURIComponent(projectId)}&userId=${encodeURIComponent(user.id)}&role=${encodeURIComponent(membership.role)}`,
      );
    }

    if (pathname.startsWith('/api/')) {
      return json({ error: 'Not found' }, 404);
    }

    return env.ASSETS.fetch(req);
  },
};
