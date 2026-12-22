import { useMemo, useState } from 'react';
import { ArrowRight, CheckCircle2, History, Plus, RefreshCw } from 'lucide-react';
import type { Decision, DecisionStatus, Role, Ticket } from '../../shared/types';

interface DecisionLogViewProps {
  decisions: Decision[];
  tickets: Ticket[];
  myRole: Role;
  highlightedDecisionId: string | null;
  onLogDecision: () => void;
  onReplaceDecision: (decision: Decision) => void;
  onOpenTicket: (ticketId: string) => void;
  onJumpToDecision: (decisionId: string) => void;
}

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return iso;
  }
}

export function DecisionLogView({
  decisions,
  tickets,
  myRole,
  highlightedDecisionId,
  onLogDecision,
  onReplaceDecision,
  onOpenTicket,
  onJumpToDecision,
}: DecisionLogViewProps) {
  const canEdit = myRole !== 'viewer';
  const [filter, setFilter] = useState<'all' | DecisionStatus>('all');
  const [query, setQuery] = useState('');

  const ticketsById = useMemo(() => new Map(tickets.map((t) => [t.id, t])), [tickets]);
  const decisionsById = useMemo(() => new Map(decisions.map((d) => [d.id, d])), [decisions]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return decisions.filter((d) => {
      if (filter !== 'all' && d.status !== filter) return false;
      if (!q) return true;
      return (
        d.key.toLowerCase().includes(q) ||
        d.title.toLowerCase().includes(q) ||
        d.decisionText.toLowerCase().includes(q) ||
        d.rationale.toLowerCase().includes(q) ||
        d.authorName.toLowerCase().includes(q)
      );
    });
  }, [decisions, filter, query]);

  const counts = useMemo(() => {
    const active = decisions.filter((d) => d.status === 'active').length;
    const replaced = decisions.length - active;
    return { all: decisions.length, active, replaced };
  }, [decisions]);

  return (
    <div className="flex-1 overflow-y-auto px-6 py-6">
      <div className="max-w-[960px] mx-auto space-y-6">
        {/* Header & controls */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <h1 className="text-[20px] font-semibold text-[#1C2430]">Decision log</h1>
            <p className="mt-1 text-[14px] text-[#5B6472]">
              A chronological record of project decisions, rationale, and replacements.
            </p>
          </div>
          {canEdit && (
            <button
              type="button"
              onClick={onLogDecision}
              className="h-9 px-4 rounded-lg bg-[#2F6FED] text-white text-[13px] font-medium hover:bg-[#255CD0] active:shadow-none shadow-[0_1px_2px_rgba(47,111,237,0.2)] flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>Log decision</span>
            </button>
          )}
        </div>

        {/* Filter bar */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-[#F0F2F5]">
            {(
              [
                ['all', `All (${counts.all})`],
                ['active', `Active (${counts.active})`],
                ['replaced', `Replaced (${counts.replaced})`],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => setFilter(val)}
                className={`h-8 px-3 rounded-[6px] text-[13px] font-medium tabular-nums cursor-pointer ${
                  filter === val
                    ? 'bg-white text-[#1C2430] shadow-[0_1px_2px_rgba(28,36,48,0.06)]'
                    : 'text-[#5B6472] hover:text-[#1C2430]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search decisions..."
            aria-label="Search decisions"
            className="w-full sm:w-[260px] h-9 px-3 rounded-lg border border-[#E3E6EB] bg-white text-[13px] text-[#1C2430] placeholder:text-[#86909F] hover:border-[#CBD1DB] focus:border-[#2F6FED] focus:outline-none"
          />
        </div>

        {/* Decision list */}
        {filtered.length === 0 ? (
          <div className="flat-card p-10 text-center space-y-3">
            <p className="text-[14px] text-[#5B6472]">
              {decisions.length === 0
                ? 'No decisions recorded for this project yet.'
                : 'No decisions match your current filter.'}
            </p>
            {canEdit && decisions.length === 0 && (
              <button
                type="button"
                onClick={onLogDecision}
                className="h-9 px-4 rounded-lg bg-[#2F6FED] text-white text-[13px] font-medium hover:bg-[#255CD0] cursor-pointer"
              >
                Log first decision
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            {filtered.map((dec) => {
              const replaces = dec.replacesId ? decisionsById.get(dec.replacesId) : null;
              const replacedBy = dec.replacedById ? decisionsById.get(dec.replacedById) : null;
              const isHighlighted = highlightedDecisionId === dec.id;

              return (
                <article
                  key={dec.id}
                  id={`decision-${dec.id}`}
                  className={`flat-card p-6 space-y-4 ${
                    isHighlighted ? 'border-[#2F6FED] ring-1 ring-[#2F6FED]' : ''
                  } ${dec.status === 'replaced' ? 'bg-[#FCFDFE]' : 'bg-white'}`}
                >
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center flex-wrap gap-x-2 gap-y-1 text-[12px] text-[#5B6472]">
                        <span className="font-mono font-medium text-[#1C2430]">{dec.key}</span>
                        <span aria-hidden="true">·</span>
                        <span
                          className={`inline-flex items-center gap-1 font-medium ${
                            dec.status === 'replaced' ? 'text-[#B45309]' : 'text-[#15803D]'
                          }`}
                        >
                          {dec.status === 'replaced' ? (
                            <History className="w-3.5 h-3.5" aria-hidden="true" />
                          ) : (
                            <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                          )}
                          {dec.status === 'replaced' ? 'Replaced' : 'Active'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{dec.authorName}</span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">{formatDate(dec.createdAt)}</span>
                      </div>

                      <h2
                        className={`text-[16px] font-semibold leading-snug ${
                          dec.status === 'replaced'
                            ? 'text-[#5B6472] line-through decoration-[#CBD1DB]'
                            : 'text-[#1C2430]'
                        }`}
                      >
                        {dec.title}
                      </h2>
                    </div>

                    {canEdit && dec.status === 'active' && (
                      <button
                        type="button"
                        onClick={() => onReplaceDecision(dec)}
                        className="h-8 px-3 rounded-lg border border-[#E3E6EB] bg-white text-[13px] font-medium text-[#1C2430] hover:border-[#2F6FED] hover:text-[#2F6FED] flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Replace</span>
                      </button>
                    )}
                  </div>

                  <div className="space-y-3 text-[14px]">
                    <div>
                      <div className="text-[12px] font-medium text-[#5B6472] mb-0.5">
                        What we decided
                      </div>
                      <p className="text-[#1C2430] whitespace-pre-wrap">{dec.decisionText}</p>
                    </div>

                    {dec.rationale && (
                      <div>
                        <div className="text-[12px] font-medium text-[#5B6472] mb-0.5">Why</div>
                        <p className="text-[#5B6472] whitespace-pre-wrap">{dec.rationale}</p>
                      </div>
                    )}
                  </div>

                  {/* Replacement links & linked tickets */}
                  {(replaces || replacedBy || dec.linkedTicketIds.length > 0) && (
                    <div className="pt-3 border-t border-[#E3E6EB] flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px]">
                      {replaces && (
                        <button
                          type="button"
                          onClick={() => onJumpToDecision(replaces.id)}
                          className="inline-flex items-center gap-1 text-[#2F6FED] hover:underline cursor-pointer"
                        >
                          <span>Replaces</span>
                          <span className="font-mono text-[12px]">{replaces.key}</span>
                        </button>
                      )}

                      {replacedBy && (
                        <button
                          type="button"
                          onClick={() => onJumpToDecision(replacedBy.id)}
                          className="inline-flex items-center gap-1 text-[#2F6FED] hover:underline cursor-pointer"
                        >
                          <span>Replaced by</span>
                          <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                          <span className="font-mono text-[12px]">{replacedBy.key}</span>
                        </button>
                      )}

                      {dec.linkedTicketIds.length > 0 && (
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[#5B6472]">
                          <span className="text-[12px]">Tickets:</span>
                          {dec.linkedTicketIds.map((tid) => {
                            const ticket = ticketsById.get(tid);
                            if (!ticket) return null;
                            return (
                              <button
                                key={tid}
                                type="button"
                                onClick={() => onOpenTicket(ticket.id)}
                                className="font-mono text-[12px] text-[#2F6FED] hover:underline cursor-pointer"
                              >
                                {ticket.key}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
