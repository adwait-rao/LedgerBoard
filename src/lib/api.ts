import type {
  CsvImportRequest,
  CsvImportResult,
  ProjectSnapshot,
  ProjectSummary,
  Role,
  Team,
  TeamInvite,
  TeamMember,
  User,
} from '../../shared/types';

export function isTrustedOAuthOrigin(origin: string): boolean {
  return origin === window.location.origin;
}

export interface AuthMeResponse {
  user: User;
  teams: Team[];
  projects: ProjectSummary[];
  pendingInvites: Array<TeamInvite & { teamName: string }>;
}

export interface TeamDetailsResponse {
  teamId: string;
  myRole: Role;
  members: TeamMember[];
  invites: TeamInvite[];
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
    ...init,
  });

  const contentType = res.headers.get('content-type') || '';
  const isJson = contentType.includes('application/json');

  let data: (T & { error?: string }) | null = null;
  if (isJson) {
    try {
      data = (await res.json()) as T & { error?: string };
    } catch {
      data = null;
    }
  }

  if (!res.ok) {
    throw new Error(data?.error || `Request failed (${res.status})`);
  }

  if (!isJson || data === null || typeof data !== 'object') {
    throw new Error(
      `API endpoint ${url} did not return JSON. Make sure your host routes /api/*, /auth/*, and /ws/* to the backend Worker or server.`,
    );
  }

  return data;
}

export const api = {
  getAuthConfig: () =>
    requestJson<{ githubConfigured: boolean; redirectUri: string }>('/api/auth/config'),

  getOAuthUrl: () => requestJson<{ url: string }>('/api/auth/url'),

  getAuthStatus: () => requestJson<{ connected: boolean }>('/api/auth/status'),

  getMe: () => requestJson<AuthMeResponse>('/api/auth/me'),

  register: (payload: { name: string; email: string; password: string }) =>
    requestJson<{ user: User }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  login: (payload: { email: string; password: string }) =>
    requestJson<{ user: User }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  logout: () =>
    requestJson<{ ok: boolean }>('/api/auth/logout', {
      method: 'POST',
    }),

  getTeamDetails: (teamId: string) =>
    requestJson<TeamDetailsResponse>(`/api/teams/${encodeURIComponent(teamId)}/details`),

  createTeam: (name: string) =>
    requestJson<{ team: Team }>('/api/teams', {
      method: 'POST',
      body: JSON.stringify({ name }),
    }),

  deleteTeam: (teamId: string) =>
    requestJson<{ ok: boolean }>(`/api/teams/${encodeURIComponent(teamId)}`, {
      method: 'DELETE',
    }),

  createInvite: (teamId: string, email: string, role: Role) =>
    requestJson<{ invite: TeamInvite }>(`/api/teams/${encodeURIComponent(teamId)}/invites`, {
      method: 'POST',
      body: JSON.stringify({ email, role }),
    }),

  revokeInvite: (teamId: string, inviteId: string) =>
    requestJson<{ ok: boolean }>(
      `/api/teams/${encodeURIComponent(teamId)}/invites/${encodeURIComponent(inviteId)}/revoke`,
      { method: 'POST' },
    ),

  acceptInvite: (token: string) =>
    requestJson<{ ok: boolean; teamId: string; role: Role }>(
      `/api/invites/${encodeURIComponent(token)}/accept`,
      { method: 'POST' },
    ),

  updateMemberRole: (teamId: string, userId: string, role: Role) =>
    requestJson<{ ok: boolean }>(
      `/api/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(userId)}`,
      { method: 'PATCH', body: JSON.stringify({ role }) },
    ),

  removeMember: (teamId: string, userId: string) =>
    requestJson<{ ok: boolean }>(
      `/api/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(userId)}`,
      { method: 'DELETE' },
    ),

  createProject: (teamId: string, name: string, keyPrefix: string) =>
    requestJson<{ project: ProjectSummary }>('/api/projects', {
      method: 'POST',
      body: JSON.stringify({ teamId, name, keyPrefix }),
    }),

  deleteProject: (projectId: string) =>
    requestJson<{ ok: boolean }>(`/api/projects/${encodeURIComponent(projectId)}`, {
      method: 'DELETE',
    }),

  importProjectCsv: (projectId: string, payload: CsvImportRequest) =>
    requestJson<CsvImportResult>(`/api/projects/${encodeURIComponent(projectId)}/import-csv`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getProjectSnapshot: (projectId: string) =>
    requestJson<ProjectSnapshot>(`/api/projects/${encodeURIComponent(projectId)}/snapshot`),
};
