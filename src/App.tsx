import { useCallback, useEffect, useMemo, useState } from 'react';
import { BookOpenCheck, LogOut, Search, Users, X } from 'lucide-react';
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
import { SyncPopover } from './components/SyncPopover';
import { TeamModal } from './components/TeamModal';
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

  const loadWorkspace = useCallback(async (selectProjectId?: string) => {
    try {
      const data = await api.getMe();
      setUser(data.user);
      setTeams(data.teams);
      setProjects(data.projects);
      setPendingInvites(data.pendingInvites);

      // Handle ?invite=<token> query param automatically if signed in
      const urlParams = new URLSearchParams(window.location.search);
      const inviteToken = urlParams.get('invite');
      if (inviteToken) {
        try {
          await api.acceptInvite(inviteToken);
          window.history.replaceState({}, '', window.location.pathname);
          const refreshed = await api.getMe();
          setTeams(refreshed.teams);
          setProjects(refreshed.projects);
          setPendingInvites(refreshed.pendingInvites);
          if (refreshed.projects.length > 0) {
            setActiveProjectId(selectProjectId || refreshed.projects[0].id);
          }
          setAuthLoading(false);
          return;
        } catch {
          // leave invite token handling to TeamModal if mismatch
        }
      }

      setActiveProjectId((prev) => {
        if (selectProjectId && data.projects.some((p) => p.id === selectProjectId)) {
          return selectProjectId;
        }
        if (prev && data.projects.some((p) => p.id === prev)) return prev;
        return data.projects[0]?.id || null;
      });
    } catch {
      setUser(null);
      setTeams([]);
      setProjects([]);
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
    <div className="h-screen flex flex-col bg-[#F7F8FA] text-[#1C2430] overflow-hidden">
      {/* Clean 3-zone top bar */}
      <header className="h-14 px-6 bg-white border-b border-[#E3E6EB] flex items-center justify-between gap-8 shrink-0">
        {/* Zone 1: Single wordmark */}
        <span className="text-[16px] font-semibold tracking-[-0.02em] text-[#1C2430] whitespace-nowrap shrink-0">
          LedgerBoard
        </span>

        {/* Zone 2: Primary navigation */}
        <nav className="flex items-center gap-6 text-[14px] font-medium" aria-label="Primary">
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
            <Users className="w-4 h-4 hidden sm:inline" aria-hidden="true" />
            <span>Teams{pendingInvites.length > 0 ? ` (${pendingInvites.length})` : ''}</span>
          </button>
        </nav>

        {/* Zone 3: Single primary action */}
        <div className="flex items-center gap-3 shrink-0">
          {canEdit && activeProject ? (
            <button
              type="button"
              onClick={() => setDecisionModalState({ open: true })}
              className="h-9 px-4 rounded-lg bg-[#2F6FED] text-white text-[13px] font-medium hover:bg-[#255CD0] active:shadow-none shadow-[0_1px_2px_rgba(47,111,237,0.2)] flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <BookOpenCheck className="w-3.5 h-3.5 hidden sm:inline" aria-hidden="true" />
              <span>Log decision</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={handleLogout}
              className="h-9 px-3 rounded-lg border border-[#E3E6EB] bg-white text-[13px] font-medium text-[#1C2430] hover:border-[#CBD1DB] whitespace-nowrap shrink-0 cursor-pointer"
            >
              Sign out
            </button>
          )}
        </div>
      </header>

      {/* Workspace toolbar */}
      <div className="px-6 py-3 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0 flex-wrap">
          {projects.length > 0 && (
            <select
              aria-label="Active project"
              value={activeProjectId || ''}
              onChange={(e) => {
                setActiveProjectId(e.target.value);
                setSelectedTicketId(null);
              }}
              className="h-9 px-3 rounded-lg border border-[#E3E6EB] bg-white text-[13px] font-medium text-[#1C2430] hover:border-[#CBD1DB] cursor-pointer max-w-[260px]"
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.teamName} / {p.name} ({p.keyPrefix})
                </option>
              ))}
            </select>
          )}

          {effectiveRole === 'viewer' && (
            <span className="text-[12px] text-[#5B6472]">Read-only viewer</span>
          )}

          {view === 'board' && activeProject && (
            <>
              <div className="relative">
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
                  className="h-9 pl-8 pr-3 w-[180px] sm:w-[210px] rounded-lg border border-[#E3E6EB] bg-white text-[13px] text-[#1C2430] placeholder:text-[#86909F] hover:border-[#CBD1DB] focus:border-[#2F6FED] focus:outline-none"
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
            </>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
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

          <button
            type="button"
            onClick={handleLogout}
            title={`Sign out (${user.name})`}
            aria-label="Sign out"
            className="h-9 px-3 rounded-lg border border-[#E3E6EB] bg-white text-[13px] font-medium text-[#5B6472] hover:text-[#1C2430] hover:border-[#CBD1DB] flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
            <span className="hidden md:inline">{user.name.split(' ')[0]}</span>
          </button>
        </div>
      </div>

      {/* Main viewport */}
      {!activeProject ? (
        <div className="flex-1 flex items-center justify-center p-6">
          <div className="flat-card p-8 max-w-[420px] text-center space-y-4">
            <h1 className="text-[18px] font-semibold text-[#1C2430]">No active project</h1>
            <p className="text-[14px] text-[#5B6472]">
              Create a project in one of your teams or accept a pending invite to get started.
            </p>
            <button
              type="button"
              onClick={() => setTeamModalOpen(true)}
              className="h-9 px-4 rounded-lg bg-[#2F6FED] text-white text-[13px] font-medium hover:bg-[#255CD0] cursor-pointer"
            >
              Open teams &amp; projects
            </button>
          </div>
        </div>
      ) : !snapshot ? (
        <div className="flex-1 px-6 pt-2 flex gap-4 overflow-hidden">
          {[1, 2, 3].map((i) => (
            <div
              key={i}
              className="w-[312px] h-[360px] rounded-lg border border-[#E3E6EB] bg-[#F0F2F5]/70 p-3 space-y-2 animate-pulse"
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

      {/* Toast */}
      {toast && (
        <div
          role={toast.tone === 'error' ? 'alert' : 'status'}
          className={`fixed bottom-5 right-5 z-50 max-w-[380px] px-4 py-3 rounded-lg border shadow-[0_10px_28px_rgba(28,36,48,0.14)] flex items-start gap-3 text-[13px] ${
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
