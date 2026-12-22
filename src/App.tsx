import { useCallback, useEffect, useMemo, useState } from 'react';
import { BookOpenCheck, KanbanSquare, LogOut, Search, Upload, Users, X } from 'lucide-react';
import type {
  Decision,
  Priority,
  ProjectSummary,
  Team,
  TeamInvite,
  User,
} from '../shared/types';
import { AuthScreen } from './components/AuthScreen';
import { BoardView } from './components/BoardView';
import { DecisionLogView } from './components/DecisionLogView';
import { DecisionModal } from './components/DecisionModal';
import { ImportCsvModal } from './components/ImportCsvModal';
import { SyncPopover } from './components/SyncPopover';
import { TeamModal } from './components/TeamModal';
import { TextureButton } from './components/TextureButton';
import { TicketModal } from './components/TicketModal';
import { useProjectSync } from './hooks/useProjectSync';
import { api } from './lib/api';

type ActiveView = 'board' | 'decisions';

export default function App() {
  const [authLoading, setAuthLoading] = useState(true);
  const [user, setUser] = useState<User | null>(null);
  const [teams, setTeams] = useState<Team[]>([]);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [pendingInvites, setPendingInvites] = useState<Array<TeamInvite & { teamName: string }>>(
    [],
  );

  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [view, setView] = useState<ActiveView>('board');
  const [searchQuery, setSearchQuery] = useState('');
  const [priorityFilter, setPriorityFilter] = useState<Priority | 'all'>('all');

  const [selectedTicketId, setSelectedTicketId] = useState<string | null>(null);
  const [decisionModalState, setDecisionModalState] = useState<{
    open: boolean;
    linkedTicketIds?: string[];
    replacingDecision?: Decision | null;
  }>({ open: false });
  const [highlightedDecisionId, setHighlightedDecisionId] = useState<string | null>(null);
  const [teamModalOpen, setTeamModalOpen] = useState(false);
  const [importModalOpen, setImportModalOpen] = useState(false);

  const loadWorkspace = useCallback(async (selectProjectId?: string) => {
    try {
      const data = await api.getMe();
      if (!data?.user || !Array.isArray(data.teams) || !Array.isArray(data.projects)) {
        throw new Error('Invalid workspace response');
      }
      const nextProjects = data.projects;
      const nextInvites = Array.isArray(data.pendingInvites) ? data.pendingInvites : [];
      setUser(data.user);
      setTeams(data.teams);
      setProjects(nextProjects);
      setPendingInvites(nextInvites);

      // Handle ?invite=<token> query param automatically if signed in
      const urlParams = new URLSearchParams(window.location.search);
      const inviteToken = urlParams.get('invite');
      if (inviteToken) {
        try {
          await api.acceptInvite(inviteToken);
          window.history.replaceState({}, '', window.location.pathname);
          const refreshed = await api.getMe();
          const refreshedProjects = Array.isArray(refreshed.projects) ? refreshed.projects : [];
          setTeams(Array.isArray(refreshed.teams) ? refreshed.teams : []);
          setProjects(refreshedProjects);
          setPendingInvites(
            Array.isArray(refreshed.pendingInvites) ? refreshed.pendingInvites : [],
          );
          if (refreshedProjects.length > 0) {
            setActiveProjectId(selectProjectId || refreshedProjects[0].id);
          }
          setAuthLoading(false);
          return;
        } catch {
          // leave invite token handling to TeamModal if mismatch
        }
      }

      setActiveProjectId((prev) => {
        if (selectProjectId && nextProjects.some((p) => p.id === selectProjectId)) {
          return selectProjectId;
        }
        if (prev && nextProjects.some((p) => p.id === prev)) return prev;
        return nextProjects[0]?.id || null;
      });
    } catch {
      setUser(null);
      setTeams([]);
      setProjects([]);
      setPendingInvites([]);
      setActiveProjectId(null);
    } finally {
      setAuthLoading(false);
    }
  }, []);

  useEffect(() => {
    loadWorkspace();
  }, [loadWorkspace]);

  const activeProject = useMemo(
    () => projects.find((p) => p.id === activeProjectId) || null,
    [activeProjectId, projects],
  );

  const handleKicked = useCallback(() => {
    setSelectedTicketId(null);
    loadWorkspace();
  }, [loadWorkspace]);

  const {
    snapshot,
    status,
    pendingCount,
    toast,
    dismissToast,
    descriptionConflict,
    clearDescriptionConflict,
    mutate,
    applyServerSnapshot,
    disconnect,
    reconnect,
    showToast,
  } = useProjectSync(activeProject?.id || null, activeProject?.keyPrefix || 'APP', user, handleKicked);

  const handleLogout = async () => {
    try {
      await api.logout();
    } catch {
      // clear client state regardless
    }
    setUser(null);
    setTeams([]);
    setProjects([]);
    setActiveProjectId(null);
    setSelectedTicketId(null);
  };

  const selectedTicket = useMemo(
    () => (snapshot && selectedTicketId ? snapshot.tickets.find((t) => t.id === selectedTicketId) || null : null),
    [selectedTicketId, snapshot],
  );

  const linkedDecisionsForTicket = useMemo(() => {
    if (!snapshot || !selectedTicket) return [];
    return snapshot.decisions.filter((d) => d.linkedTicketIds.includes(selectedTicket.id));
  }, [selectedTicket, snapshot]);

  const jumpToDecision = (decisionId: string) => {
    setSelectedTicketId(null);
    setView('decisions');
    setHighlightedDecisionId(decisionId);
    window.setTimeout(() => {
      document.getElementById(`decision-${decisionId}`)?.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      });
    }, 60);
    window.setTimeout(() => setHighlightedDecisionId(null), 2600);
  };

  const openTicketFromDecision = (ticketId: string) => {
    setView('board');
    setSelectedTicketId(ticketId);
  };

  if (authLoading) {
    return (
      <div className="min-h-screen bg-[#F7F8FA] flex items-center justify-center text-[14px] text-[#5B6472]">
        Loading LedgerBoard...
      </div>
    );
  }

  if (!user) {
    return <AuthScreen onAuthenticated={() => loadWorkspace()} />;
  }

  const effectiveRole = snapshot?.myRole || activeProject?.role || 'viewer';
  const canEdit = effectiveRole !== 'viewer';

  return (
    <div className="h-[100dvh] flex flex-col bg-[#F7F8FA] text-[#1C2430] overflow-hidden">
      {/* Clean 3-zone top bar */}
      <header className="h-14 px-4 sm:px-6 bg-white border-b border-[#E3E6EB] flex items-center justify-between gap-4 sm:gap-8 shrink-0">
        {/* Zone 1: Single wordmark */}
        <span className="text-[16px] font-semibold tracking-[-0.02em] text-[#1C2430] whitespace-nowrap shrink-0">
          LedgerBoard
        </span>

        {/* Zone 2: Primary navigation (desktop/tablet) */}
        <nav className="hidden md:flex items-center gap-6 text-[14px] font-medium" aria-label="Primary">
          <button
            type="button"
            onClick={() => setView('board')}
            className={`h-14 flex items-center border-b-2 whitespace-nowrap shrink-0 cursor-pointer ${
              view === 'board'
                ? 'border-[#2F6FED] text-[#1C2430]'
                : 'border-transparent text-[#5B6472] hover:text-[#1C2430]'
            }`}
          >
            Board
          </button>
          <button
            type="button"
            onClick={() => setView('decisions')}
            className={`h-14 flex items-center border-b-2 whitespace-nowrap shrink-0 cursor-pointer ${
              view === 'decisions'
                ? 'border-[#2F6FED] text-[#1C2430]'
                : 'border-transparent text-[#5B6472] hover:text-[#1C2430]'
            }`}
          >
            Decisions
          </button>
          <button
            type="button"
            onClick={() => setTeamModalOpen(true)}
            className="h-14 flex items-center gap-1.5 border-b-2 border-transparent text-[#5B6472] hover:text-[#1C2430] whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Users className="w-4 h-4" aria-hidden="true" />
            <span>Teams{pendingInvites.length > 0 ? ` (${pendingInvites.length})` : ''}</span>
          </button>
        </nav>

        {/* Zone 3: Single primary action */}
        <div className="flex items-center gap-2 shrink-0">
          {canEdit && activeProject ? (
            <TextureButton
              variant="accent"
              size="default"
              onClick={() => setDecisionModalState({ open: true })}
            >
              <BookOpenCheck className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Log decision</span>
            </TextureButton>
          ) : (
            <TextureButton variant="minimal" size="default" onClick={handleLogout}>
              Sign out
            </TextureButton>
          )}
        </div>
      </header>

      {/* Workspace toolbar — responsive 2-row compact layout on mobile */}
      <div className="px-4 sm:px-6 py-2.5 sm:py-3 flex flex-col md:flex-row md:items-center justify-between gap-2.5 shrink-0">
        <div className="flex items-center justify-between md:justify-start gap-2 sm:gap-3 min-w-0">
          {projects.length > 0 && (
            <select
              aria-label="Active project"
              value={activeProjectId || ''}
              onChange={(e) => {
                setActiveProjectId(e.target.value);
                setSelectedTicketId(null);
              }}
              className="h-9 px-2.5 sm:px-3 rounded-lg border border-[#E3E6EB] bg-white text-[13px] font-medium text-[#1C2430] hover:border-[#CBD1DB] cursor-pointer flex-1 min-w-0 md:flex-none md:max-w-[260px]"
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.teamName} / {p.name} ({p.keyPrefix})
                </option>
              ))}
            </select>
          )}

          {effectiveRole === 'viewer' && (
            <span className="hidden sm:inline text-[12px] text-[#5B6472] whitespace-nowrap">
              Read-only viewer
            </span>
          )}

          <div className="flex md:hidden items-center gap-1.5 shrink-0">
            {activeProject && (
              <SyncPopover
                status={status}
                seq={snapshot?.seq || 0}
                pendingCount={pendingCount}
                onlineUserIds={snapshot?.onlineUserIds || []}
                members={snapshot?.members || []}
                onDisconnect={disconnect}
                onReconnect={reconnect}
              />
            )}
            <TextureButton
              variant="icon"
              size="icon"
              onClick={handleLogout}
              title={`Sign out (${user.name})`}
              aria-label="Sign out"
            >
              <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
            </TextureButton>
          </div>
        </div>

        <div className="flex items-center gap-2 min-w-0">
          {view === 'board' && activeProject && (
            <div className="grid grid-cols-[1fr_auto] sm:flex items-center gap-2 w-full md:w-auto">
              <div className="relative min-w-0">
                <Search
                  className="w-3.5 h-3.5 text-[#5B6472] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter tickets..."
                  aria-label="Filter tickets"
                  className="h-9 pl-8 pr-3 w-full sm:w-[200px] rounded-lg border border-[#E3E6EB] bg-white text-[13px] text-[#1C2430] placeholder:text-[#86909F] hover:border-[#CBD1DB] focus:border-[#2F6FED] focus:outline-none"
                />
              </div>

              <select
                aria-label="Filter by priority"
                value={priorityFilter}
                onChange={(e) => setPriorityFilter(e.target.value as Priority | 'all')}
                className="h-9 px-2.5 rounded-lg border border-[#E3E6EB] bg-white text-[13px] text-[#1C2430] hover:border-[#CBD1DB] cursor-pointer"
              >
                <option value="all">All priorities</option>
                <option value="urgent">Urgent</option>
                <option value="high">High</option>
                <option value="medium">Medium</option>
                <option value="low">Low</option>
              </select>

              {canEdit && snapshot && (
                <TextureButton
                  variant="secondary"
                  size="default"
                  onClick={() => setImportModalOpen(true)}
                  className="col-span-2 sm:col-span-1"
                  aria-label="Import tickets from CSV"
                >
                  <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Import CSV</span>
                </TextureButton>
              )}
            </div>
          )}

          <div className="hidden md:flex items-center gap-2 shrink-0">
            {activeProject && (
              <SyncPopover
                status={status}
                seq={snapshot?.seq || 0}
                pendingCount={pendingCount}
                onlineUserIds={snapshot?.onlineUserIds || []}
                members={snapshot?.members || []}
                onDisconnect={disconnect}
                onReconnect={reconnect}
              />
            )}

            <TextureButton
              variant="minimal"
              size="default"
              onClick={handleLogout}
              title={`Sign out (${user.name})`}
              aria-label="Sign out"
            >
              <LogOut className="w-3.5 h-3.5 text-[#5B6472]" aria-hidden="true" />
              <span>{user.name.split(' ')[0]}</span>
            </TextureButton>
          </div>
        </div>
      </div>

      {/* Main viewport */}
      {!activeProject ? (
        <div className="flex-1 flex items-center justify-center p-4 sm:p-6 pb-20 md:pb-6">
          <div className="flat-card p-6 sm:p-8 max-w-[420px] w-full text-center space-y-4">
            <h1 className="text-[18px] font-semibold text-[#1C2430]">No active project</h1>
            <p className="text-[14px] text-[#5B6472]">
              Create a project in one of your teams or accept a pending invite to get started.
            </p>
            <TextureButton
              variant="accent"
              size="default"
              onClick={() => setTeamModalOpen(true)}
            >
              Open teams &amp; projects
            </TextureButton>
          </div>
        </div>
      ) : !snapshot ? (
        <div className="flex-1 px-4 sm:px-6 pt-2 flex gap-4 overflow-hidden">
          {[1, 2, 3].map((i) => (
            <div
              key={i}
              className="w-[84vw] max-w-[312px] sm:w-[312px] h-[360px] shrink-0 rounded-lg border border-[#E3E6EB] bg-[#F0F2F5]/70 p-3 space-y-2 animate-pulse"
            >
              <div className="h-5 w-24 rounded bg-[#E3E6EB]" />
              <div className="h-24 rounded-lg bg-white border border-[#E3E6EB]" />
              <div className="h-24 rounded-lg bg-white border border-[#E3E6EB]" />
            </div>
          ))}
        </div>
      ) : view === 'board' ? (
        <BoardView
          columns={snapshot.columns}
          tickets={snapshot.tickets}
          comments={snapshot.comments}
          decisions={snapshot.decisions}
          members={snapshot.members}
          myRole={effectiveRole}
          searchQuery={searchQuery}
          priorityFilter={priorityFilter}
          onMutate={mutate}
          onSelectTicket={(tid) => setSelectedTicketId(tid)}
          onReadOnlyAttempt={() => showToast('error', 'Viewers have read-only access.')}
        />
      ) : (
        <DecisionLogView
          decisions={snapshot.decisions}
          tickets={snapshot.tickets}
          myRole={effectiveRole}
          highlightedDecisionId={highlightedDecisionId}
          onLogDecision={() => setDecisionModalState({ open: true })}
          onReplaceDecision={(dec) =>
            setDecisionModalState({ open: true, replacingDecision: dec })
          }
          onOpenTicket={openTicketFromDecision}
          onJumpToDecision={jumpToDecision}
        />
      )}

      {/* Modals */}
      {selectedTicket && snapshot && (
        <TicketModal
          ticket={selectedTicket}
          columns={snapshot.columns}
          members={snapshot.members}
          comments={snapshot.comments.filter((c) => c.ticketId === selectedTicket.id)}
          linkedDecisions={linkedDecisionsForTicket}
          myRole={effectiveRole}
          descriptionConflict={descriptionConflict}
          onClearConflict={clearDescriptionConflict}
          onMutate={mutate}
          onLogDecisionForTicket={(tid) =>
            setDecisionModalState({ open: true, linkedTicketIds: [tid] })
          }
          onOpenDecision={jumpToDecision}
          onClose={() => setSelectedTicketId(null)}
        />
      )}

      {decisionModalState.open && snapshot && (
        <DecisionModal
          user={user}
          tickets={snapshot.tickets}
          initialLinkedTicketIds={decisionModalState.linkedTicketIds}
          replacingDecision={decisionModalState.replacingDecision || null}
          onMutate={mutate}
          onClose={() => setDecisionModalState({ open: false })}
        />
      )}

      {teamModalOpen && (
        <TeamModal
          user={user}
          teams={teams}
          projects={projects}
          activeTeamId={activeProject?.teamId || teams[0]?.id || null}
          pendingInvites={pendingInvites}
          onWorkspaceChanged={loadWorkspace}
          onClose={() => setTeamModalOpen(false)}
        />
      )}

      {importModalOpen && activeProject && snapshot && (
        <ImportCsvModal
          projectId={activeProject.id}
          projectName={activeProject.name}
          columns={snapshot.columns}
          tickets={snapshot.tickets}
          members={snapshot.members}
          onImported={(result) => {
            applyServerSnapshot(result.snapshot);
            const parts = [
              `Imported ${result.importedCount} ${result.importedCount === 1 ? 'ticket' : 'tickets'}`,
            ];
            if (result.createdColumnsCount > 0) {
              parts.push(`created ${result.createdColumnsCount} ${result.createdColumnsCount === 1 ? 'column' : 'columns'}`);
            }
            if (result.removedTicketsCount > 0) {
              parts.push(`replaced ${result.removedTicketsCount} existing`);
            }
            showToast('success', `${parts.join(', ')}.`);
          }}
          onClose={() => setImportModalOpen(false)}
        />
      )}

      {/* Mobile thumb-zone bottom navigation */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden fixed bottom-0 left-0 right-0 z-30 bg-white border-t border-[#E3E6EB] pb-safe"
      >
        <div className="grid grid-cols-3 h-14">
          <button
            type="button"
            onClick={() => setView('board')}
            className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium cursor-pointer ${
              view === 'board' ? 'text-[#2F6FED]' : 'text-[#5B6472]'
            }`}
          >
            <KanbanSquare className="w-5 h-5" aria-hidden="true" />
            <span>Board</span>
          </button>
          <button
            type="button"
            onClick={() => setView('decisions')}
            className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium cursor-pointer ${
              view === 'decisions' ? 'text-[#2F6FED]' : 'text-[#5B6472]'
            }`}
          >
            <BookOpenCheck className="w-5 h-5" aria-hidden="true" />
            <span>Decisions</span>
          </button>
          <button
            type="button"
            onClick={() => setTeamModalOpen(true)}
            className="flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium text-[#5B6472] cursor-pointer"
          >
            <Users className="w-5 h-5" aria-hidden="true" />
            <span>Teams{pendingInvites.length > 0 ? ` (${pendingInvites.length})` : ''}</span>
          </button>
        </div>
      </nav>

      {/* Toast */}
      {toast && (
        <div
          role={toast.tone === 'error' ? 'alert' : 'status'}
          className={`fixed bottom-16 md:bottom-5 right-4 left-4 md:left-auto md:right-5 z-50 md:max-w-[380px] px-4 py-3 rounded-lg border shadow-[0_10px_28px_rgba(28,36,48,0.14)] flex items-start gap-3 text-[13px] ${
            toast.tone === 'error'
              ? 'bg-[#FDF2F2] border-[#F3C6C6] text-[#991B1B]'
              : toast.tone === 'success'
                ? 'bg-[#F2FBF5] border-[#BCE3C8] text-[#166534]'
                : 'bg-white border-[#E3E6EB] text-[#1C2430]'
          }`}
        >
          <span className="flex-1">{toast.text}</span>
          <button
            type="button"
            onClick={dismissToast}
            aria-label="Dismiss notification"
            className="p-0.5 rounded hover:opacity-75 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
