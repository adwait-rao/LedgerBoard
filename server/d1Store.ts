import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ProjectSummary, Role, Team, TeamInvite, TeamMember, User } from '../shared/types.ts';
import { SESSION_TTL_MS, hashPassword, sha256Hex, verifyPassword } from './auth.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const D1_PATH = path.join(DATA_DIR, 'd1.sqlite');

function ensureDir(dir: string) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export class D1Store {
  private db: DatabaseSync;

  constructor(dbPath = D1_PATH) {
    ensureDir(path.dirname(dbPath));
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.initSchema();
  }

  private initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        avatar_url TEXT,
        provider TEXT NOT NULL,
        provider_id TEXT,
        password_hash TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS teams (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        is_personal INTEGER NOT NULL DEFAULT 0,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS team_members (
        team_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('owner', 'member', 'viewer')),
        joined_at TEXT NOT NULL,
        PRIMARY KEY (team_id, user_id),
        FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS team_invites (
        id TEXT PRIMARY KEY,
        team_id TEXT NOT NULL,
        email TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('owner', 'member', 'viewer')),
        token TEXT NOT NULL UNIQUE,
        invited_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        accepted_at TEXT,
        FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        team_id TEXT NOT NULL,
        name TEXT NOT NULL,
        key_prefix TEXT NOT NULL,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
      CREATE INDEX IF NOT EXISTS idx_members_user ON team_members(user_id);
      CREATE INDEX IF NOT EXISTS idx_invites_email ON team_invites(email);
      CREATE INDEX IF NOT EXISTS idx_projects_team ON projects(team_id);
    `);
  }

  private mapUser(row: Record<string, unknown>): User {
    return {
      id: String(row['id']),
      email: String(row['email']),
      name: String(row['name']),
      avatarUrl: row['avatar_url'] ? String(row['avatar_url']) : null,
      provider: row['provider'] === 'github' ? 'github' : 'email',
      createdAt: String(row['created_at']),
    };
  }

  private ensurePersonalWorkspace(userId: string, name: string): { teamId: string; projectId: string | null } {
    const existing = this.db
      .prepare('SELECT team_id FROM team_members WHERE user_id = ? LIMIT 1')
      .get(userId);
    if (existing) {
      return { teamId: String(existing['team_id']), projectId: null };
    }

    const now = new Date().toISOString();
    const teamId = `team_${crypto.randomUUID().slice(0, 12)}`;
    const firstWord = name.trim().split(/\s+/)[0] || 'My';
    const teamName = `${firstWord}'s Workspace`;

    this.db
      .prepare('INSERT INTO teams (id, name, is_personal, created_by, created_at) VALUES (?, ?, 1, ?, ?)')
      .run(teamId, teamName, userId, now);

    this.db
      .prepare('INSERT INTO team_members (team_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)')
      .run(teamId, userId, 'owner', now);

    const projectId = `proj_${crypto.randomUUID().slice(0, 12)}`;
    this.db
      .prepare('INSERT INTO projects (id, team_id, name, key_prefix, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(projectId, teamId, 'Core App', 'APP', userId, now);

    return { teamId, projectId };
  }

  upsertGitHubUser(input: {
    providerId: string;
    email: string;
    name: string;
    avatarUrl: string | null;
  }): { user: User; seededProjectId: string | null } {
    const normalizedEmail = input.email.trim().toLowerCase();
    const now = new Date().toISOString();
    const existing = this.db
      .prepare('SELECT * FROM users WHERE email = ? OR (provider = ? AND provider_id = ?) LIMIT 1')
      .get(normalizedEmail, 'github', input.providerId);

    let user: User;
    if (existing) {
      this.db
        .prepare(
          'UPDATE users SET name = ?, avatar_url = ?, provider = ?, provider_id = ? WHERE id = ?',
        )
        .run(input.name, input.avatarUrl, 'github', input.providerId, String(existing['id']));
      const refreshed = this.db
        .prepare('SELECT * FROM users WHERE id = ?')
        .get(String(existing['id']))!;
      user = this.mapUser(refreshed);
    } else {
      const id = `usr_${crypto.randomUUID().slice(0, 12)}`;
      this.db
        .prepare(
          'INSERT INTO users (id, email, name, avatar_url, provider, provider_id, password_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?)',
        )
        .run(id, normalizedEmail, input.name, input.avatarUrl, 'github', input.providerId, now);
      const inserted = this.db.prepare('SELECT * FROM users WHERE id = ?').get(id)!;
      user = this.mapUser(inserted);
    }

    const { projectId } = this.ensurePersonalWorkspace(user.id, user.name);
    return { user, seededProjectId: projectId };
  }

  registerEmailUser(input: {
    email: string;
    name: string;
    password: string;
  }): { user?: User; seededProjectId?: string | null; error?: string } {
    const email = input.email.trim().toLowerCase();
    const name = input.name.trim();
    if (!email || !email.includes('@') || email.length > 200) {
      return { error: 'Enter a valid email address.' };
    }
    if (!name || name.length > 100) {
      return { error: 'Enter your display name.' };
    }
    if (!input.password || input.password.length < 8) {
      return { error: 'Password must be at least 8 characters.' };
    }

    const existing = this.db.prepare('SELECT id FROM users WHERE email = ? LIMIT 1').get(email);
    if (existing) {
      return { error: 'An account with this email already exists. Sign in instead.' };
    }

    const id = `usr_${crypto.randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    const pwHash = hashPassword(input.password);

    this.db
      .prepare(
        'INSERT INTO users (id, email, name, avatar_url, provider, provider_id, password_hash, created_at) VALUES (?, ?, ?, NULL, ?, NULL, ?, ?)',
      )
      .run(id, email, name, 'email', pwHash, now);

    const user = this.mapUser(this.db.prepare('SELECT * FROM users WHERE id = ?').get(id)!);
    const { projectId } = this.ensurePersonalWorkspace(user.id, user.name);
    return { user, seededProjectId: projectId };
  }

  loginEmailUser(emailRaw: string, password: string): { user?: User; error?: string } {
    const email = emailRaw.trim().toLowerCase();
    if (!email || !password) {
      return { error: 'Email and password are required.' };
    }
    const row = this.db.prepare('SELECT * FROM users WHERE email = ? LIMIT 1').get(email);
    if (!row || !row['password_hash']) {
      return { error: 'Invalid email or password.' };
    }
    const ok = verifyPassword(password, String(row['password_hash']));
    if (!ok) {
      return { error: 'Invalid email or password.' };
    }
    return { user: this.mapUser(row) };
  }

  createSession(userId: string, rawToken: string): void {
    const now = Date.now();
    this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
    const tokenHash = sha256Hex(rawToken);
    this.db
      .prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
      .run(tokenHash, userId, now + SESSION_TTL_MS, new Date(now).toISOString());
  }

  getUserBySessionToken(rawToken: string | undefined): User | null {
    if (!rawToken) return null;
    const tokenHash = sha256Hex(rawToken);
    const now = Date.now();
    const row = this.db
      .prepare(
        `SELECT u.*, s.expires_at
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ?
         LIMIT 1`,
      )
      .get(tokenHash);
    if (!row) return null;
    if (Number(row['expires_at']) <= now) {
      this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
      return null;
    }
    return this.mapUser(row);
  }

  deleteSession(rawToken: string | undefined): void {
    if (!rawToken) return;
    this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256Hex(rawToken));
  }

  getUserById(userId: string): User | null {
    const row = this.db.prepare('SELECT * FROM users WHERE id = ? LIMIT 1').get(userId);
    return row ? this.mapUser(row) : null;
  }

  listTeamsForUser(userId: string): Team[] {
    const rows = this.db
      .prepare(
        `SELECT t.id, t.name, t.is_personal, t.created_at, tm.role,
                (SELECT COUNT(*) FROM team_members tm2 WHERE tm2.team_id = t.id) AS member_count
         FROM teams t
         JOIN team_members tm ON tm.team_id = t.id
         WHERE tm.user_id = ?
         ORDER BY t.is_personal DESC, t.created_at ASC`,
      )
      .all(userId);

    return rows.map((r) => ({
      id: String(r['id']),
      name: String(r['name']),
      role: String(r['role']) as Role,
      memberCount: Number(r['member_count']),
      isPersonal: Number(r['is_personal']) === 1,
      createdAt: String(r['created_at']),
    }));
  }

  getUserRoleInTeam(userId: string, teamId: string): Role | null {
    const row = this.db
      .prepare('SELECT role FROM team_members WHERE user_id = ? AND team_id = ? LIMIT 1')
      .get(userId, teamId);
    return row ? (String(row['role']) as Role) : null;
  }

  getUserRoleInProject(userId: string, projectId: string): { role: Role; teamId: string } | null {
    const row = this.db
      .prepare(
        `SELECT tm.role, p.team_id
         FROM projects p
         JOIN team_members tm ON tm.team_id = p.team_id
         WHERE p.id = ? AND tm.user_id = ?
         LIMIT 1`,
      )
      .get(projectId, userId);
    if (!row) return null;
    return { role: String(row['role']) as Role, teamId: String(row['team_id']) };
  }

  getProject(projectId: string): { id: string; teamId: string; name: string; keyPrefix: string } | null {
    const row = this.db
      .prepare('SELECT id, team_id, name, key_prefix FROM projects WHERE id = ? LIMIT 1')
      .get(projectId);
    if (!row) return null;
    return {
      id: String(row['id']),
      teamId: String(row['team_id']),
      name: String(row['name']),
      keyPrefix: String(row['key_prefix']),
    };
  }

  listProjectsForUser(userId: string): ProjectSummary[] {
    const rows = this.db
      .prepare(
        `SELECT p.id, p.team_id, p.name, p.key_prefix, p.created_at, t.name AS team_name, tm.role
         FROM projects p
         JOIN teams t ON t.id = p.team_id
         JOIN team_members tm ON tm.team_id = p.team_id
         WHERE tm.user_id = ?
         ORDER BY p.created_at ASC`,
      )
      .all(userId);

    return rows.map((r) => ({
      id: String(r['id']),
      teamId: String(r['team_id']),
      teamName: String(r['team_name']),
      name: String(r['name']),
      keyPrefix: String(r['key_prefix']),
      role: String(r['role']) as Role,
      createdAt: String(r['created_at']),
    }));
  }

  listProjectsInTeam(teamId: string): Array<{ id: string; name: string; keyPrefix: string }> {
    const rows = this.db
      .prepare('SELECT id, name, key_prefix FROM projects WHERE team_id = ?')
      .all(teamId);
    return rows.map((r) => ({
      id: String(r['id']),
      name: String(r['name']),
      keyPrefix: String(r['key_prefix']),
    }));
  }

  createTeam(ownerId: string, nameRaw: string): { team?: Team; error?: string } {
    const name = nameRaw.trim();
    if (!name || name.length > 80) {
      return { error: 'Team name must be between 1 and 80 characters.' };
    }
    const teamId = `team_${crypto.randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    this.db
      .prepare('INSERT INTO teams (id, name, is_personal, created_by, created_at) VALUES (?, ?, 0, ?, ?)')
      .run(teamId, name, ownerId, now);
    this.db
      .prepare('INSERT INTO team_members (team_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)')
      .run(teamId, ownerId, 'owner', now);

    return {
      team: {
        id: teamId,
        name,
        role: 'owner',
        memberCount: 1,
        isPersonal: false,
        createdAt: now,
      },
    };
  }

  createProject(
    userId: string,
    teamId: string,
    nameRaw: string,
    keyPrefixRaw: string,
  ): { project?: ProjectSummary; error?: string; status?: number } {
    const role = this.getUserRoleInTeam(userId, teamId);
    if (!role) return { error: 'Not a member of this team.', status: 403 };
    if (role === 'viewer') return { error: 'Viewers cannot create projects.', status: 403 };

    const name = nameRaw.trim();
    const keyPrefix = keyPrefixRaw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    if (!name || name.length > 80) return { error: 'Project name is required (max 80 chars).', status: 400 };
    if (!keyPrefix || keyPrefix.length < 2) {
      return { error: 'Key prefix must be 2–6 letters or digits (e.g. APP, WEB).', status: 400 };
    }

    const teamRow = this.db.prepare('SELECT name FROM teams WHERE id = ? LIMIT 1').get(teamId);
    if (!teamRow) return { error: 'Team not found.', status: 404 };

    const id = `proj_${crypto.randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    this.db
      .prepare('INSERT INTO projects (id, team_id, name, key_prefix, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, teamId, name, keyPrefix, userId, now);

    return {
      project: {
        id,
        teamId,
        teamName: String(teamRow['name']),
        name,
        keyPrefix,
        role,
        createdAt: now,
      },
    };
  }

  deleteProject(
    actorId: string,
    projectId: string,
  ): { ok?: boolean; teamId?: string; error?: string; status?: number } {
    const project = this.getProject(projectId);
    if (!project) return { error: 'Project not found.', status: 404 };
    const role = this.getUserRoleInTeam(actorId, project.teamId);
    if (role !== 'owner') {
      return { error: 'Only team owners can delete projects.', status: 403 };
    }
    this.db.prepare('DELETE FROM projects WHERE id = ?').run(projectId);
    return { ok: true, teamId: project.teamId };
  }

  deleteTeam(
    actorId: string,
    teamId: string,
  ): { ok?: boolean; projectIds?: string[]; error?: string; status?: number } {
    const teamRow = this.db.prepare('SELECT id FROM teams WHERE id = ? LIMIT 1').get(teamId);
    if (!teamRow) return { error: 'Team not found.', status: 404 };
    const role = this.getUserRoleInTeam(actorId, teamId);
    if (role !== 'owner') {
      return { error: 'Only team owners can delete teams.', status: 403 };
    }
    const projectIds = this.listProjectsInTeam(teamId).map((p) => p.id);
    this.db.prepare('DELETE FROM teams WHERE id = ?').run(teamId);
    return { ok: true, projectIds };
  }

  listTeamMembers(teamId: string): TeamMember[] {
    const rows = this.db
      .prepare(
        `SELECT u.id AS user_id, u.name, u.email, u.avatar_url, tm.role, tm.joined_at
         FROM team_members tm
         JOIN users u ON u.id = tm.user_id
         WHERE tm.team_id = ?
         ORDER BY CASE tm.role WHEN 'owner' THEN 0 WHEN 'member' THEN 1 ELSE 2 END, tm.joined_at ASC`,
      )
      .all(teamId);

    return rows.map((r) => ({
      userId: String(r['user_id']),
      name: String(r['name']),
      email: String(r['email']),
      avatarUrl: r['avatar_url'] ? String(r['avatar_url']) : null,
      role: String(r['role']) as Role,
      joinedAt: String(r['joined_at']),
    }));
  }

  listTeamInvites(teamId: string): TeamInvite[] {
    const rows = this.db
      .prepare(
        `SELECT i.*, u.name AS invited_by_name
         FROM team_invites i
         JOIN users u ON u.id = i.invited_by
         WHERE i.team_id = ? AND i.accepted_at IS NULL
         ORDER BY i.created_at DESC`,
      )
      .all(teamId);

    return rows.map((r) => ({
      id: String(r['id']),
      teamId: String(r['team_id']),
      email: String(r['email']),
      role: String(r['role']) as Role,
      token: String(r['token']),
      invitedBy: String(r['invited_by']),
      invitedByName: String(r['invited_by_name']),
      createdAt: String(r['created_at']),
      acceptedAt: r['accepted_at'] ? String(r['accepted_at']) : null,
    }));
  }

  listPendingInvitesForEmail(emailRaw: string): Array<TeamInvite & { teamName: string }> {
    const email = emailRaw.trim().toLowerCase();
    const rows = this.db
      .prepare(
        `SELECT i.*, u.name AS invited_by_name, t.name AS team_name
         FROM team_invites i
         JOIN users u ON u.id = i.invited_by
         JOIN teams t ON t.id = i.team_id
         WHERE i.email = ? AND i.accepted_at IS NULL
         ORDER BY i.created_at DESC`,
      )
      .all(email);

    return rows.map((r) => ({
      id: String(r['id']),
      teamId: String(r['team_id']),
      teamName: String(r['team_name']),
      email: String(r['email']),
      role: String(r['role']) as Role,
      token: String(r['token']),
      invitedBy: String(r['invited_by']),
      invitedByName: String(r['invited_by_name']),
      createdAt: String(r['created_at']),
      acceptedAt: null,
    }));
  }

  createInvite(
    actorId: string,
    teamId: string,
    emailRaw: string,
    role: Role,
  ): { invite?: TeamInvite; error?: string; status?: number } {
    const actorRole = this.getUserRoleInTeam(actorId, teamId);
    if (actorRole !== 'owner') {
      return { error: 'Only team owners can invite members.', status: 403 };
    }
    const email = emailRaw.trim().toLowerCase();
    if (!email || !email.includes('@')) {
      return { error: 'Enter a valid email address.', status: 400 };
    }
    if (!['owner', 'member', 'viewer'].includes(role)) {
      return { error: 'Invalid role.', status: 400 };
    }

    // Check if user is already a member
    const existingMember = this.db
      .prepare(
        `SELECT tm.user_id FROM team_members tm
         JOIN users u ON u.id = tm.user_id
         WHERE tm.team_id = ? AND u.email = ? LIMIT 1`,
      )
      .get(teamId, email);
    if (existingMember) {
      return { error: 'That person is already on this team.', status: 409 };
    }

    // Revoke previous open invite for same email/team
    this.db
      .prepare('DELETE FROM team_invites WHERE team_id = ? AND email = ? AND accepted_at IS NULL')
      .run(teamId, email);

    const id = `inv_${crypto.randomUUID().slice(0, 12)}`;
    const token = crypto.randomBytes(20).toString('hex');
    const now = new Date().toISOString();
    const actor = this.getUserById(actorId);

    this.db
      .prepare(
        'INSERT INTO team_invites (id, team_id, email, role, token, invited_by, created_at, accepted_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)',
      )
      .run(id, teamId, email, role, token, actorId, now);

    return {
      invite: {
        id,
        teamId,
        email,
        role,
        token,
        invitedBy: actorId,
        invitedByName: actor?.name || 'Owner',
        createdAt: now,
        acceptedAt: null,
      },
    };
  }

  revokeInvite(actorId: string, teamId: string, inviteId: string): { ok?: boolean; error?: string; status?: number } {
    const actorRole = this.getUserRoleInTeam(actorId, teamId);
    if (actorRole !== 'owner') {
      return { error: 'Only team owners can revoke invites.', status: 403 };
    }
    this.db
      .prepare('DELETE FROM team_invites WHERE id = ? AND team_id = ? AND accepted_at IS NULL')
      .run(inviteId, teamId);
    return { ok: true };
  }

  acceptInvite(user: User, tokenRaw: string): { teamId?: string; role?: Role; error?: string; status?: number } {
    const token = tokenRaw.trim();
    if (!token) return { error: 'Invite token required.', status: 400 };
    const invite = this.db
      .prepare('SELECT * FROM team_invites WHERE token = ? AND accepted_at IS NULL LIMIT 1')
      .get(token);
    if (!invite) return { error: 'Invite not found or already accepted.', status: 404 };

    // Email check: must match invited email unless accepted via explicit token by matching account
    if (String(invite['email']).toLowerCase() !== user.email.toLowerCase()) {
      return {
        error: `This invite is addressed to ${String(invite['email'])}. Sign in with that email to accept.`,
        status: 403,
      };
    }

    const teamId = String(invite['team_id']);
    const role = String(invite['role']) as Role;
    const now = new Date().toISOString();

    this.db
      .prepare(
        'INSERT OR IGNORE INTO team_members (team_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)',
      )
      .run(teamId, user.id, role, now);
    this.db.prepare('UPDATE team_invites SET accepted_at = ? WHERE id = ?').run(now, String(invite['id']));

    return { teamId, role };
  }

  updateMemberRole(
    actorId: string,
    teamId: string,
    targetUserId: string,
    nextRole: Role,
  ): { ok?: boolean; error?: string; status?: number } {
    const actorRole = this.getUserRoleInTeam(actorId, teamId);
    if (actorRole !== 'owner') {
      return { error: 'Only team owners can change member roles.', status: 403 };
    }
    if (!['owner', 'member', 'viewer'].includes(nextRole)) {
      return { error: 'Invalid role.', status: 400 };
    }

    const targetRole = this.getUserRoleInTeam(targetUserId, teamId);
    if (!targetRole) {
      return { error: 'Member not found in this team.', status: 404 };
    }
    if (targetRole === 'owner' && nextRole !== 'owner') {
      const owners = this.db
        .prepare("SELECT COUNT(*) AS cnt FROM team_members WHERE team_id = ? AND role = 'owner'")
        .get(teamId);
      if (Number(owners?.['cnt'] ?? 0) <= 1) {
        return { error: 'A team must have at least one owner.', status: 400 };
      }
    }

    this.db
      .prepare('UPDATE team_members SET role = ? WHERE team_id = ? AND user_id = ?')
      .run(nextRole, teamId, targetUserId);
    return { ok: true };
  }

  removeMember(
    actorId: string,
    teamId: string,
    targetUserId: string,
  ): { ok?: boolean; error?: string; status?: number } {
    const actorRole = this.getUserRoleInTeam(actorId, teamId);
    const isSelf = actorId === targetUserId;
    if (actorRole !== 'owner' && !isSelf) {
      return { error: 'Only team owners can remove members.', status: 403 };
    }

    const targetRole = this.getUserRoleInTeam(targetUserId, teamId);
    if (!targetRole) {
      return { error: 'Member not found in this team.', status: 404 };
    }
    if (targetRole === 'owner') {
      const owners = this.db
        .prepare("SELECT COUNT(*) AS cnt FROM team_members WHERE team_id = ? AND role = 'owner'")
        .get(teamId);
      if (Number(owners?.['cnt'] ?? 0) <= 1) {
        return { error: 'Cannot remove the last owner from a team.', status: 400 };
      }
    }

    this.db
      .prepare('DELETE FROM team_members WHERE team_id = ? AND user_id = ?')
      .run(teamId, targetUserId);
    return { ok: true };
  }
}

export const d1Store = new D1Store();
