import http from 'node:http';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import dotenv from 'dotenv';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { WebSocketServer } from 'ws';
import type { ClientWsMessage, CsvImportRequest, Role } from './shared/types.ts';
import {
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
  STATE_COOKIE_NAME,
  consumeOAuthState,
  createOAuthState,
  generateSessionToken,
  getRedirectUri,
  isAllowedRequestOrigin,
  parseCookieHeader,
  renderOAuthCallbackHtml,
} from './server/auth.ts';
import { d1Store } from './server/d1Store.ts';
import { roomManager } from './server/projectRoom.ts';

dotenv.config();

const GITHUB_AUTHORIZE_URL = 'https://github.com/login/oauth/authorize';
const GITHUB_TOKEN_URL = 'https://github.com/login/oauth/access_token';

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());

const SESSION_COOKIE_OPTS = {
  httpOnly: true,
  secure: true,
  sameSite: 'none' as const,
  path: '/',
};

const STATE_COOKIE_OPTS = {
  httpOnly: true,
  secure: true,
  sameSite: 'none' as const,
  path: '/auth/callback',
};

function getAuthenticatedUser(req: express.Request) {
  const token = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  return d1Store.getUserBySessionToken(token);
}

function checkMutationOrigin(req: express.Request, res: express.Response): boolean {
  const ok = isAllowedRequestOrigin(
    req.headers.origin,
    req.headers['x-forwarded-host'],
    req.headers.host,
  );
  if (!ok) {
    res.status(403).json({ error: 'Forbidden request origin.' });
    return false;
  }
  return true;
}

// ---------- Auth Endpoints ----------

app.get('/api/auth/config', (_req, res) => {
  const githubConfigured = Boolean(
    process.env['GITHUB_CLIENT_ID'] && process.env['GITHUB_CLIENT_SECRET'],
  );
  res.json({
    githubConfigured,
    redirectUri: getRedirectUri('/auth/callback'),
  });
});

app.get('/api/auth/url', (_req, res) => {
  const clientId = process.env['GITHUB_CLIENT_ID'];
  if (!clientId) {
    res.status(500).json({
      error: 'GITHUB_CLIENT_ID is not configured in Settings > Secrets.',
    });
    return;
  }

  const { state, nonce } = createOAuthState();
  res.cookie(STATE_COOKIE_NAME, nonce, {
    ...STATE_COOKIE_OPTS,
    maxAge: 10 * 60 * 1000,
  });

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: getRedirectUri('/auth/callback'),
    response_type: 'code',
    scope: 'read:user user:email',
    state,
  });
  res.json({ url: `${GITHUB_AUTHORIZE_URL}?${params.toString()}` });
});

app.get(['/auth/callback', '/auth/callback/'], async (req, res) => {
  const error = typeof req.query['error'] === 'string' ? req.query['error'] : undefined;
  const code = typeof req.query['code'] === 'string' ? req.query['code'] : undefined;
  const state = typeof req.query['state'] === 'string' ? req.query['state'] : undefined;
  const stateNonce = req.cookies?.[STATE_COOKIE_NAME] as string | undefined;

  res.clearCookie(STATE_COOKIE_NAME, STATE_COOKIE_OPTS);

  if (error || !code || !consumeOAuthState(state, stateNonce)) {
    res
      .status(400)
      .type('html')
      .send(renderOAuthCallbackHtml(false, error || 'Invalid or expired OAuth state.'));
    return;
  }

  try {
    const tokenResp = await fetch(GITHUB_TOKEN_URL, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        client_id: process.env['GITHUB_CLIENT_ID'] || '',
        client_secret: process.env['GITHUB_CLIENT_SECRET'] || '',
        code,
        redirect_uri: getRedirectUri('/auth/callback'),
      }),
    });

    const tokenData = (await tokenResp.json()) as {
      access_token?: string;
      error?: string;
      error_description?: string;
    };
    if (!tokenResp.ok || !tokenData.access_token) {
      throw new Error(tokenData.error_description || tokenData.error || 'Token exchange failed');
    }

    const ghHeaders = {
      Authorization: `Bearer ${tokenData.access_token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'LedgerBoard',
    };
    const userResp = await fetch('https://api.github.com/user', { headers: ghHeaders });
    if (!userResp.ok) throw new Error('Failed to fetch GitHub profile');
    const ghUser = (await userResp.json()) as {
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
        const primary = emails.find((e) => e.primary && e.verified) || emails.find((e) => e.verified);
        email = primary?.email || emails[0]?.email || '';
      }
    }
    if (!email) {
      email = `${ghUser.login}@users.noreply.github.com`;
    }

    const { user, seededProjectId } = d1Store.upsertGitHubUser({
      providerId: String(ghUser.id),
      email,
      name: ghUser.name || ghUser.login,
      avatarUrl: ghUser.avatar_url || null,
    });

    if (seededProjectId) {
      roomManager.getRoom(seededProjectId, { id: user.id, name: user.name });
    }

    const sessionToken = generateSessionToken();
    d1Store.createSession(user.id, sessionToken);
    res.cookie(SESSION_COOKIE_NAME, sessionToken, {
      ...SESSION_COOKIE_OPTS,
      maxAge: SESSION_TTL_MS,
    });
    res.type('html').send(renderOAuthCallbackHtml(true));
  } catch (err) {
    console.error('GitHub OAuth callback error:', err);
    res
      .status(500)
      .type('html')
      .send(renderOAuthCallbackHtml(false, 'GitHub sign-in failed. Please try again.'));
  }
});

app.get('/api/auth/status', (req, res) => {
  const user = getAuthenticatedUser(req);
  res.json({ connected: Boolean(user) });
});

app.post('/api/auth/register', (req, res) => {
  if (!checkMutationOrigin(req, res)) return;
  const { email, name, password } = req.body as {
    email?: string;
    name?: string;
    password?: string;
  };
  const result = d1Store.registerEmailUser({
    email: String(email || ''),
    name: String(name || ''),
    password: String(password || ''),
  });
  if (result.error || !result.user) {
    res.status(400).json({ error: result.error || 'Registration failed.' });
    return;
  }

  if (result.seededProjectId) {
    roomManager.getRoom(result.seededProjectId, { id: result.user.id, name: result.user.name });
  }

  const sessionToken = generateSessionToken();
  d1Store.createSession(result.user.id, sessionToken);
  res.cookie(SESSION_COOKIE_NAME, sessionToken, {
    ...SESSION_COOKIE_OPTS,
    maxAge: SESSION_TTL_MS,
  });
  res.status(201).json({ user: result.user });
});

app.post('/api/auth/login', (req, res) => {
  if (!checkMutationOrigin(req, res)) return;
  const { email, password } = req.body as { email?: string; password?: string };
  const result = d1Store.loginEmailUser(String(email || ''), String(password || ''));
  if (result.error || !result.user) {
    res.status(401).json({ error: result.error || 'Invalid credentials.' });
    return;
  }

  const sessionToken = generateSessionToken();
  d1Store.createSession(result.user.id, sessionToken);
  res.cookie(SESSION_COOKIE_NAME, sessionToken, {
    ...SESSION_COOKIE_OPTS,
    maxAge: SESSION_TTL_MS,
  });
  res.json({ user: result.user });
});

app.post('/api/auth/logout', (req, res) => {
  if (!checkMutationOrigin(req, res)) return;
  const token = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  d1Store.deleteSession(token);
  res.clearCookie(SESSION_COOKIE_NAME, SESSION_COOKIE_OPTS);
  res.json({ ok: true });
});

app.get('/api/auth/me', (req, res) => {
  const user = getAuthenticatedUser(req);
  if (!user) {
    res.status(401).json({ error: 'Not authenticated' });
    return;
  }
  const teams = d1Store.listTeamsForUser(user.id);
  const projects = d1Store.listProjectsForUser(user.id);
  const pendingInvites = d1Store.listPendingInvitesForEmail(user.email);
  res.json({ user, teams, projects, pendingInvites });
});

// ---------- Teams & Projects Endpoints ----------

app.get('/api/teams/:teamId/details', (req, res) => {
  const user = getAuthenticatedUser(req);
  if (!user) {
    res.status(401).json({ error: 'Not authenticated' });
    return;
  }
  const teamId = req.params['teamId'];
  const role = d1Store.getUserRoleInTeam(user.id, teamId);
  if (!role) {
    res.status(403).json({ error: 'Not a member of this team.' });
    return;
  }
  const members = d1Store.listTeamMembers(teamId);
  const invites = role === 'owner' ? d1Store.listTeamInvites(teamId) : [];
  res.json({ teamId, myRole: role, members, invites });
});

app.post('/api/teams', (req, res) => {
  if (!checkMutationOrigin(req, res)) return;
  const user = getAuthenticatedUser(req);
  if (!user) {
    res.status(401).json({ error: 'Not authenticated' });
    return;
  }
  const result = d1Store.createTeam(user.id, String(req.body?.name || ''));
  if (result.error || !result.team) {
    res.status(400).json({ error: result.error || 'Could not create team.' });
    return;
  }
  res.status(201).json({ team: result.team });
});

app.delete('/api/teams/:teamId', (req, res) => {
  if (!checkMutationOrigin(req, res)) return;
  const user = getAuthenticatedUser(req);
  if (!user) {
    res.status(401).json({ error: 'Not authenticated' });
    return;
  }
  const teamId = req.params['teamId'];
  const result = d1Store.deleteTeam(user.id, teamId);
  if (result.error) {
    res.status(result.status || 400).json({ error: result.error });
    return;
  }
  roomManager.destroyProjects(result.projectIds || [], 'Team deleted');
  res.json({ ok: true });
});

app.post('/api/teams/:teamId/invites', (req, res) => {
  if (!checkMutationOrigin(req, res)) return;
  const user = getAuthenticatedUser(req);
  if (!user) {
    res.status(401).json({ error: 'Not authenticated' });
    return;
  }
  const role = String(req.body?.role || 'member') as Role;
  const result = d1Store.createInvite(user.id, req.params['teamId'], String(req.body?.email || ''), role);
  if (result.error || !result.invite) {
    res.status(result.status || 400).json({ error: result.error });
    return;
  }
  res.status(201).json({ invite: result.invite });
});

app.post('/api/teams/:teamId/invites/:inviteId/revoke', (req, res) => {
  if (!checkMutationOrigin(req, res)) return;
  const user = getAuthenticatedUser(req);
  if (!user) {
    res.status(401).json({ error: 'Not authenticated' });
    return;
  }
  const result = d1Store.revokeInvite(user.id, req.params['teamId'], req.params['inviteId']);
  if (result.error) {
    res.status(result.status || 400).json({ error: result.error });
    return;
  }
  res.json({ ok: true });
});

app.post('/api/invites/:token/accept', (req, res) => {
  if (!checkMutationOrigin(req, res)) return;
  const user = getAuthenticatedUser(req);
  if (!user) {
    res.status(401).json({ error: 'Not authenticated' });
    return;
  }
  const result = d1Store.acceptInvite(user, req.params['token']);
  if (result.error || !result.teamId) {
    res.status(result.status || 400).json({ error: result.error });
    return;
  }
  roomManager.refreshTeam(result.teamId);
  res.json({ ok: true, teamId: result.teamId, role: result.role });
});

app.patch('/api/teams/:teamId/members/:userId', (req, res) => {
  if (!checkMutationOrigin(req, res)) return;
  const user = getAuthenticatedUser(req);
  if (!user) {
    res.status(401).json({ error: 'Not authenticated' });
    return;
  }
  const teamId = req.params['teamId'];
  const nextRole = String(req.body?.role || '') as Role;
  const result = d1Store.updateMemberRole(user.id, teamId, req.params['userId'], nextRole);
  if (result.error) {
    res.status(result.status || 400).json({ error: result.error });
    return;
  }
  roomManager.refreshTeam(teamId);
  res.json({ ok: true });
});

app.delete('/api/teams/:teamId/members/:userId', (req, res) => {
  if (!checkMutationOrigin(req, res)) return;
  const user = getAuthenticatedUser(req);
  if (!user) {
    res.status(401).json({ error: 'Not authenticated' });
    return;
  }
  const teamId = req.params['teamId'];
  const targetUserId = req.params['userId'];
  const result = d1Store.removeMember(user.id, teamId, targetUserId);
  if (result.error) {
    res.status(result.status || 400).json({ error: result.error });
    return;
  }
  // Immediately disconnect removed member from all open project WebSockets in this team
  roomManager.disconnectUserFromTeam(teamId, targetUserId, 'Removed from team');
  res.json({ ok: true });
});

app.post('/api/projects', (req, res) => {
  if (!checkMutationOrigin(req, res)) return;
  const user = getAuthenticatedUser(req);
  if (!user) {
    res.status(401).json({ error: 'Not authenticated' });
    return;
  }
  const result = d1Store.createProject(
    user.id,
    String(req.body?.teamId || ''),
    String(req.body?.name || ''),
    String(req.body?.keyPrefix || ''),
  );
  if (result.error || !result.project) {
    res.status(result.status || 400).json({ error: result.error });
    return;
  }
  // Initialize its dedicated SQLite room
  roomManager.getRoom(result.project.id);
  res.status(201).json({ project: result.project });
});

app.delete('/api/projects/:projectId', (req, res) => {
  if (!checkMutationOrigin(req, res)) return;
  const user = getAuthenticatedUser(req);
  if (!user) {
    res.status(401).json({ error: 'Not authenticated' });
    return;
  }
  const projectId = req.params['projectId'];
  const result = d1Store.deleteProject(user.id, projectId);
  if (result.error) {
    res.status(result.status || 400).json({ error: result.error });
    return;
  }
  roomManager.destroyProject(projectId, 'Project deleted');
  res.json({ ok: true });
});

app.post('/api/projects/:projectId/import-csv', (req, res) => {
  if (!checkMutationOrigin(req, res)) return;
  const user = getAuthenticatedUser(req);
  if (!user) {
    res.status(401).json({ error: 'Not authenticated' });
    return;
  }
  const projectId = req.params['projectId'];
  const membership = d1Store.getUserRoleInProject(user.id, projectId);
  if (!membership) {
    res.status(403).json({ error: 'Not authorized to access this project.' });
    return;
  }
  if (membership.role === 'viewer') {
    res.status(403).json({ error: 'Viewers have read-only access and cannot import tickets.' });
    return;
  }
  const room = roomManager.getRoom(projectId);
  if (!room) {
    res.status(404).json({ error: 'Project not found.' });
    return;
  }
  const body = (req.body || {}) as Partial<CsvImportRequest>;
  const imported = room.importCsv(
    { id: user.id, name: user.name },
    body.mode as CsvImportRequest['mode'],
    Array.isArray(body.tickets) ? body.tickets : [],
    body.mutationId,
  );
  if (imported.error || !imported.result) {
    res.status(imported.status || 400).json({ error: imported.error || 'Import failed.' });
    return;
  }
  res.json(imported.result);
});

app.get('/api/projects/:projectId/snapshot', (req, res) => {
  const user = getAuthenticatedUser(req);
  if (!user) {
    res.status(401).json({ error: 'Not authenticated' });
    return;
  }
  const projectId = req.params['projectId'];
  const membership = d1Store.getUserRoleInProject(user.id, projectId);
  if (!membership) {
    res.status(403).json({ error: 'Not authorized to access this project.' });
    return;
  }
  const room = roomManager.getRoom(projectId);
  if (!room) {
    res.status(404).json({ error: 'Project not found.' });
    return;
  }
  res.json(room.getSnapshot(user.id));
});

// ---------- Server + WebSocket Upgrade (Origin + Auth + Role checked) ----------

async function startServer() {
  const port = Number(process.env['PORT'] || 3000);
  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    try {
      const origin = req.headers.origin;
      if (!isAllowedRequestOrigin(origin, req.headers['x-forwarded-host'], req.headers.host)) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }

      const url = new URL(req.url || '/', 'http://localhost');
      const match = /^\/ws\/projects\/([^/]+)$/.exec(url.pathname);
      if (!match) {
        socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
        socket.destroy();
        return;
      }

      const projectId = decodeURIComponent(match[1]);
      const cookies = parseCookieHeader(req.headers.cookie);
      const user = d1Store.getUserBySessionToken(cookies[SESSION_COOKIE_NAME]);
      if (!user) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }

      const membership = d1Store.getUserRoleInProject(user.id, projectId);
      if (!membership) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }

      const room = roomManager.getRoom(projectId);
      if (!room) {
        socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
        socket.destroy();
        return;
      }

      const lastSeqParam = Number(url.searchParams.get('lastSeq') || '0');
      const lastSeq = Number.isFinite(lastSeqParam) && lastSeqParam > 0 ? lastSeqParam : 0;

      wss.handleUpgrade(req, socket, head, (ws) => {
        const client = room.addClient(ws, { id: user.id, name: user.name }, membership.role, lastSeq);

        ws.on('message', (raw) => {
          let parsed: ClientWsMessage;
          try {
            parsed = JSON.parse(String(raw)) as ClientWsMessage;
          } catch {
            return;
          }

          if (parsed.type === 'ping') {
            if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: 'pong' }));
            return;
          }
          if (parsed.type === 'sync_request') {
            room.sendSyncState(client, Number(parsed.lastSeq || 0));
            return;
          }
          if (parsed.type === 'mutate') {
            room.handleMutation(client, parsed.mutationId, parsed.action);
          }
        });

        ws.on('close', () => {
          room.removeClient(client);
        });
        ws.on('error', () => {
          room.removeClient(client);
        });
      });
    } catch {
      socket.destroy();
    }
  });

  if (process.env['NODE_ENV'] !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve('dist');
    app.use(express.static(distPath));
    app.get(/.*/, (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  server.listen(port, '0.0.0.0', () => {
    console.log(`LedgerBoard server listening on http://0.0.0.0:${port}`);
  });
}

startServer();
