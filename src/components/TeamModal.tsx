import React, { useEffect, useState } from 'react';
import { Copy, Check, Plus, Trash2, X } from 'lucide-react';
import type {
  ProjectSummary,
  Role,
  Team,
  TeamInvite,
  TeamMember,
  User,
} from '../../shared/types';
import { api } from '../lib/api';
import { TextureButton } from './TextureButton';

interface TeamModalProps {
  user: User;
  teams: Team[];
  projects: ProjectSummary[];
  activeTeamId: string | null;
  pendingInvites: Array<TeamInvite & { teamName: string }>;
  onWorkspaceChanged: (selectProjectId?: string) => Promise<void>;
  onClose: () => void;
}

export function TeamModal({
  user,
  teams,
  projects,
  activeTeamId,
  pendingInvites,
  onWorkspaceChanged,
  onClose,
}: TeamModalProps) {
  const [selectedTeamId, setSelectedTeamId] = useState<string>(
    activeTeamId || teams[0]?.id || '',
  );
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [invites, setInvites] = useState<TeamInvite[]>([]);
  const [myRole, setMyRole] = useState<Role>('viewer');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<Role>('member');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [newTeamName, setNewTeamName] = useState('');
  const [newProjName, setNewProjName] = useState('');
  const [newProjKey, setNewProjKey] = useState('');
  const [confirmDeleteProjectId, setConfirmDeleteProjectId] = useState<string | null>(null);
  const [confirmDeleteTeam, setConfirmDeleteTeam] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const loadTeamDetails = async (teamId: string) => {
    if (!teamId) return;
    setLoading(true);
    setError(null);
    try {
      const data = await api.getTeamDetails(teamId);
      setMembers(data.members);
      setInvites(data.invites);
      setMyRole(data.myRole);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load team details.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setConfirmDeleteProjectId(null);
    setConfirmDeleteTeam(false);
    if (selectedTeamId) {
      loadTeamDetails(selectedTeamId);
    } else {
      setMembers([]);
      setInvites([]);
      setMyRole('viewer');
    }
  }, [selectedTeamId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      await api.createInvite(selectedTeamId, inviteEmail, inviteRole);
      setInviteEmail('');
      setMessage('Invite created. Share the link below or have them sign in with that email.');
      await loadTeamDetails(selectedTeamId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send invite.');
    }
  };

  const handleRevokeInvite = async (inviteId: string) => {
    try {
      await api.revokeInvite(selectedTeamId, inviteId);
      await loadTeamDetails(selectedTeamId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not revoke invite.');
    }
  };

  const handleAcceptInvite = async (token: string) => {
    setError(null);
    try {
      const res = await api.acceptInvite(token);
      await onWorkspaceChanged();
      setSelectedTeamId(res.teamId);
      setMessage('Joined team successfully.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not accept invite.');
    }
  };

  const handleChangeRole = async (memberUserId: string, role: Role) => {
    setError(null);
    try {
      await api.updateMemberRole(selectedTeamId, memberUserId, role);
      await loadTeamDetails(selectedTeamId);
      await onWorkspaceChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update role.');
    }
  };

  const handleRemoveMember = async (memberUserId: string) => {
    setError(null);
    try {
      await api.removeMember(selectedTeamId, memberUserId);
      await loadTeamDetails(selectedTeamId);
      await onWorkspaceChanged();
      setMessage('Member removed and disconnected from active sessions.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not remove member.');
    }
  };

  const handleCreateTeam = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTeamName.trim()) return;
    setError(null);
    try {
      const { team } = await api.createTeam(newTeamName.trim());
      setNewTeamName('');
      await onWorkspaceChanged();
      setSelectedTeamId(team.id);
      setMessage(`Created team "${team.name}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create team.');
    }
  };

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newProjName.trim() || !newProjKey.trim()) return;
    setError(null);
    try {
      const { project } = await api.createProject(selectedTeamId, newProjName, newProjKey);
      setNewProjName('');
      setNewProjKey('');
      await onWorkspaceChanged(project.id);
      setMessage(`Created project ${project.name} (${project.keyPrefix}).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create project.');
    }
  };

  const handleDeleteProject = async (project: ProjectSummary) => {
    setError(null);
    setMessage(null);
    setDeleting(true);
    try {
      await api.deleteProject(project.id);
      setConfirmDeleteProjectId(null);
      await onWorkspaceChanged();
      setMessage(`Deleted project "${project.name}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete project.');
    } finally {
      setDeleting(false);
    }
  };

  const handleDeleteTeam = async (team: Team) => {
    setError(null);
    setMessage(null);
    setDeleting(true);
    try {
      await api.deleteTeam(team.id);
      setConfirmDeleteTeam(false);
      const remaining = teams.filter((t) => t.id !== team.id);
      setSelectedTeamId(remaining[0]?.id || '');
      await onWorkspaceChanged();
      setMessage(`Deleted team "${team.name}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete team.');
    } finally {
      setDeleting(false);
    }
  };

  const copyToken = (id: string, token: string) => {
    const inviteUrl = `${window.location.origin}/?invite=${token}`;
    navigator.clipboard?.writeText(inviteUrl).catch(() => {});
    setCopiedId(id);
    window.setTimeout(() => setCopiedId(null), 2000);
  };

  const selectedTeam = teams.find((t) => t.id === selectedTeamId);
  const teamProjects = projects.filter((p) => p.teamId === selectedTeamId);
  const isOwner = myRole === 'owner';

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#1C2430]/35 p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Teams and members"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[780px] max-h-[92dvh] sm:max-h-[90vh] bg-white border border-[#E3E6EB] rounded-t-2xl sm:rounded-lg shadow-[0_20px_50px_rgba(28,36,48,0.18)] flex flex-col overflow-hidden pb-safe"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sm:hidden w-9 h-1 rounded-full bg-[#D1D6DE] mx-auto mt-2.5" aria-hidden="true" />
        <div className="flex items-center justify-between px-4 sm:px-6 py-3.5 sm:py-4 border-b border-[#E3E6EB]">
          <div className="min-w-0">
            <h2 className="text-[16px] font-semibold text-[#1C2430]">Teams &amp; projects</h2>
            <p className="text-[12px] text-[#5B6472] truncate">
              Signed in as {user.name} ({user.email})
            </p>
          </div>
          <TextureButton
            variant="icon"
            size="icon"
            onClick={onClose}
            aria-label="Close teams dialog"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </TextureButton>
        </div>

        <div className="flex-1 overflow-y-auto grid grid-cols-1 md:grid-cols-[220px_1fr]">
          {/* Team list sidebar */}
          <div className="p-4 border-b md:border-b-0 md:border-r border-[#E3E6EB] bg-[#F7F8FA]/60 space-y-4">
            <div className="space-y-1">
              <div className="px-2 text-[12px] font-medium text-[#5B6472] mb-1">Your teams</div>
              <div className="flex md:flex-col gap-1.5 overflow-x-auto md:overflow-visible pb-1 md:pb-0">
              {teams.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setSelectedTeamId(t.id)}
                  className={`min-w-[140px] md:min-w-0 md:w-full px-2.5 py-2 rounded-lg text-left text-[13px] shrink-0 cursor-pointer ${
                    t.id === selectedTeamId
                      ? 'bg-white border border-[#E3E6EB] font-medium text-[#1C2430] shadow-[0_1px_2px_rgba(28,36,48,0.04)]'
                      : 'text-[#5B6472] hover:text-[#1C2430] hover:bg-white/60 border border-transparent'
                  }`}
                >
                  <div className="truncate">{t.name}</div>
                  <div className="text-[11px] text-[#5B6472] tabular-nums">
                    {t.role} · {t.memberCount} {t.memberCount === 1 ? 'member' : 'members'}
                  </div>
                </button>
              ))}
              </div>
            </div>

            <form onSubmit={handleCreateTeam} className="pt-3 border-t border-[#E3E6EB] space-y-2">
              <label htmlFor="new-team" className="block text-[12px] font-medium text-[#5B6472]">
                New team
              </label>
              <div className="flex md:flex-col gap-2">
                <input
                  id="new-team"
                  type="text"
                  value={newTeamName}
                  onChange={(e) => setNewTeamName(e.target.value)}
                  placeholder="Product Eng"
                  className="flex-1 md:w-full h-8 px-2.5 rounded-lg border border-[#E3E6EB] bg-white text-[13px] text-[#1C2430] placeholder:text-[#86909F]"
                />
                <TextureButton
                  type="submit"
                  variant="minimal"
                  size="sm"
                  disabled={!newTeamName.trim()}
                  className="md:w-full"
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Create team</span>
                </TextureButton>
              </div>
            </form>
          </div>

          {/* Right detail panel */}
          <div className="p-4 sm:p-6 space-y-6">
            {pendingInvites.length > 0 && (
              <div className="p-3 rounded-lg border border-[#C6DAF9] bg-[#EEF3FE] space-y-2">
                <div className="text-[13px] font-medium text-[#1C2430]">
                  Pending invites for your email
                </div>
                {pendingInvites.map((inv) => (
                  <div
                    key={inv.id}
                    className="flex items-center justify-between gap-2 text-[13px]"
                  >
                    <span className="text-[#1C2430]">
                      Join <strong>{inv.teamName}</strong> as {inv.role}
                    </span>
                    <TextureButton
                      type="button"
                      variant="accent"
                      size="xs"
                      onClick={() => handleAcceptInvite(inv.token)}
                    >
                      Accept
                    </TextureButton>
                  </div>
                ))}
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="p-3 rounded-lg border border-[#F3C6C6] bg-[#FDF2F2] text-[13px] text-[#991B1B]"
              >
                {error}
              </div>
            )}
            {message && (
              <div className="p-3 rounded-lg border border-[#BCE3C8] bg-[#F2FBF5] text-[13px] text-[#166534]">
                {message}
              </div>
            )}

            {selectedTeam && (
              <>
                {/* Projects in team */}
                <div className="space-y-3">
                  <h3 className="text-[14px] font-semibold text-[#1C2430]">
                    Projects in {selectedTeam.name}
                  </h3>
                  {teamProjects.length > 0 ? (
                    <div className="divide-y divide-[#E3E6EB] border border-[#E3E6EB] rounded-lg">
                      {teamProjects.map((p) => (
                        <div
                          key={p.id}
                          className="px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[13px]"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="font-mono text-[12px] text-[#5B6472] shrink-0">
                              {p.keyPrefix}
                            </span>
                            <span className="font-medium text-[#1C2430] truncate">{p.name}</span>
                          </div>
                          {confirmDeleteProjectId === p.id ? (
                            <div className="flex items-center gap-1.5 shrink-0">
                              <span className="text-[12px] text-[#991B1B]">Delete?</span>
                              <TextureButton
                                variant="destructive"
                                size="xs"
                                disabled={deleting}
                                onClick={() => handleDeleteProject(p)}
                              >
                                {deleting ? 'Deleting...' : 'Confirm'}
                              </TextureButton>
                              <TextureButton
                                variant="minimal"
                                size="xs"
                                disabled={deleting}
                                onClick={() => setConfirmDeleteProjectId(null)}
                              >
                                Cancel
                              </TextureButton>
                            </div>
                          ) : (
                            <div className="flex items-center gap-2 shrink-0">
                              <button
                                type="button"
                                onClick={async () => {
                                  await onWorkspaceChanged(p.id);
                                  onClose();
                                }}
                                className="text-[12px] text-[#2F6FED] font-medium hover:underline cursor-pointer"
                              >
                                Open board
                              </button>
                              {isOwner && (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteProjectId(p.id)}
                                  aria-label={`Delete project ${p.name}`}
                                  className="p-1.5 rounded-lg text-[#5B6472] hover:text-[#B91C1C] hover:bg-[#FDF2F2] cursor-pointer"
                                >
                                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[13px] text-[#5B6472]">No projects in this team yet.</p>
                  )}

                  {myRole !== 'viewer' && (
                    <form
                      onSubmit={handleCreateProject}
                      className="flex flex-col sm:flex-row gap-2"
                    >
                      <input
                        type="text"
                        value={newProjName}
                        onChange={(e) => setNewProjName(e.target.value)}
                        placeholder="Project name"
                        className="flex-1 h-9 px-3 rounded-lg border border-[#E3E6EB] bg-white text-[13px] text-[#1C2430] placeholder:text-[#86909F]"
                      />
                      <input
                        type="text"
                        value={newProjKey}
                        onChange={(e) =>
                          setNewProjKey(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6))
                        }
                        placeholder="KEY"
                        aria-label="Project key prefix"
                        className="w-full sm:w-[88px] h-9 px-3 rounded-lg border border-[#E3E6EB] bg-white font-mono text-[13px] text-[#1C2430] placeholder:text-[#86909F]"
                      />
                      <TextureButton
                        type="submit"
                        variant="accent"
                        size="default"
                        disabled={!newProjName.trim() || newProjKey.trim().length < 2}
                        className="w-full sm:w-auto"
                      >
                        Create project
                      </TextureButton>
                    </form>
                  )}
                </div>

                {/* Members */}
                <div className="space-y-3 pt-4 border-t border-[#E3E6EB]">
                  <div className="flex items-center justify-between">
                    <h3 className="text-[14px] font-semibold text-[#1C2430]">Members</h3>
                    <span className="text-[12px] text-[#5B6472] tabular-nums">
                      {members.length}
                    </span>
                  </div>

                  {loading ? (
                    <p className="text-[13px] text-[#5B6472]">Loading members...</p>
                  ) : (
                    <div className="divide-y divide-[#E3E6EB] border border-[#E3E6EB] rounded-lg">
                      {members.map((m) => (
                        <div
                          key={m.userId}
                          className="px-3 py-2.5 flex items-center justify-between gap-3 text-[13px]"
                        >
                          <div className="min-w-0">
                            <div className="font-medium text-[#1C2430] truncate">
                              {m.name} {m.userId === user.id && <span className="text-[#5B6472] font-normal">(you)</span>}
                            </div>
                            <div className="text-[12px] text-[#5B6472] truncate">{m.email}</div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            {isOwner ? (
                              <select
                                aria-label={`Role for ${m.name}`}
                                value={m.role}
                                onChange={(e) => handleChangeRole(m.userId, e.target.value as Role)}
                                className="h-8 px-2 rounded-lg border border-[#E3E6EB] bg-white text-[12px] text-[#1C2430] cursor-pointer"
                              >
                                <option value="owner">Owner</option>
                                <option value="member">Member</option>
                                <option value="viewer">Viewer (read-only)</option>
                              </select>
                            ) : (
                              <span className="text-[12px] text-[#5B6472] capitalize">{m.role}</span>
                            )}

                            {(isOwner || m.userId === user.id) && members.length > 1 && (
                              <button
                                type="button"
                                onClick={() => handleRemoveMember(m.userId)}
                                aria-label={`Remove ${m.name}`}
                                className="p-1.5 rounded-lg text-[#5B6472] hover:text-[#B91C1C] hover:bg-[#FDF2F2] cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Invite form (owner only) */}
                {isOwner && (
                  <div className="space-y-3 pt-4 border-t border-[#E3E6EB]">
                    <h3 className="text-[14px] font-semibold text-[#1C2430]">Invite member</h3>
                    <form onSubmit={handleInvite} className="flex flex-col sm:flex-row gap-2">
                      <input
                        type="email"
                        required
                        value={inviteEmail}
                        onChange={(e) => setInviteEmail(e.target.value)}
                        placeholder="teammate@company.com"
                        className="flex-1 h-9 px-3 rounded-lg border border-[#E3E6EB] bg-white text-[13px] text-[#1C2430] placeholder:text-[#86909F]"
                      />
                      <select
                        aria-label="Invited role"
                        value={inviteRole}
                        onChange={(e) => setInviteRole(e.target.value as Role)}
                        className="h-9 px-2.5 rounded-lg border border-[#E3E6EB] bg-white text-[13px] text-[#1C2430] cursor-pointer"
                      >
                        <option value="member">Member</option>
                        <option value="viewer">Viewer (read-only)</option>
                        <option value="owner">Owner</option>
                      </select>
                      <TextureButton
                        type="submit"
                        variant="accent"
                        size="default"
                        className="w-full sm:w-auto"
                      >
                        Send invite
                      </TextureButton>
                    </form>

                    {invites.length > 0 && (
                      <div className="divide-y divide-[#E3E6EB] border border-[#E3E6EB] rounded-lg">
                        {invites.map((inv) => (
                          <div
                            key={inv.id}
                            className="px-3 py-2 flex items-center justify-between gap-2 text-[12px]"
                          >
                            <div className="min-w-0">
                              <span className="font-medium text-[#1C2430]">{inv.email}</span>
                              <span className="mx-1.5 text-[#CBD1DB]">·</span>
                              <span className="text-[#5B6472] capitalize">{inv.role}</span>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <button
                                type="button"
                                onClick={() => copyToken(inv.id, inv.token)}
                                className="inline-flex items-center gap-1 text-[#2F6FED] hover:underline cursor-pointer"
                              >
                                {copiedId === inv.id ? (
                                  <>
                                    <Check className="w-3.5 h-3.5" aria-hidden="true" />
                                    <span>Copied</span>
                                  </>
                                ) : (
                                  <>
                                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                                    <span>Copy link</span>
                                  </>
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleRevokeInvite(inv.id)}
                                className="text-[#5B6472] hover:text-[#B91C1C] cursor-pointer"
                              >
                                Revoke
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Delete team (owner only) */}
                {isOwner && (
                  <div className="space-y-3 pt-4 border-t border-[#E3E6EB]">
                    <h3 className="text-[14px] font-semibold text-[#991B1B]">Delete team</h3>
                    {confirmDeleteTeam ? (
                      <div className="p-3 rounded-lg border border-[#F3C6C6] bg-[#FDF2F2] space-y-3 text-[13px]">
                        <p className="text-[#991B1B]">
                          Permanently delete <strong>{selectedTeam.name}</strong>, all{' '}
                          <strong>{teamProjects.length}</strong>{' '}
                          {teamProjects.length === 1 ? 'project' : 'projects'}, tickets, comments,
                          and decisions? Active sessions will be disconnected immediately.
                        </p>
                        <div className="flex flex-wrap items-center gap-2">
                          <TextureButton
                            variant="destructive"
                            size="sm"
                            disabled={deleting}
                            onClick={() => handleDeleteTeam(selectedTeam)}
                          >
                            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>{deleting ? 'Deleting team...' : 'Confirm delete team'}</span>
                          </TextureButton>
                          <TextureButton
                            variant="minimal"
                            size="sm"
                            disabled={deleting}
                            onClick={() => setConfirmDeleteTeam(false)}
                          >
                            Cancel
                          </TextureButton>
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <p className="text-[12px] text-[#5B6472]">
                          Permanently remove this team and all of its projects and board data.
                        </p>
                        <TextureButton
                          variant="destructive"
                          size="sm"
                          onClick={() => setConfirmDeleteTeam(true)}
                          className="shrink-0 w-full sm:w-auto"
                        >
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Delete team</span>
                        </TextureButton>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
