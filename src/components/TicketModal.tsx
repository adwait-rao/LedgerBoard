import React, { useEffect, useState } from 'react';
import { AlertTriangle, BookOpenCheck, MessageSquare, Trash2, X } from 'lucide-react';
import type {
  Column,
  Decision,
  MutationAction,
  Priority,
  Role,
  TeamMember,
  Ticket,
  TicketComment,
} from '../../shared/types';
import type { DescriptionConflict } from '../hooks/useProjectSync';

interface TicketModalProps {
  ticket: Ticket;
  columns: Column[];
  members: TeamMember[];
  comments: TicketComment[];
  linkedDecisions: Decision[];
  myRole: Role;
  descriptionConflict: DescriptionConflict | null;
  onClearConflict: (ticketId: string) => void;
  onMutate: (action: MutationAction) => void;
  onLogDecisionForTicket: (ticketId: string) => void;
  onOpenDecision: (decisionId: string) => void;
  onClose: () => void;
}

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export function TicketModal({
  ticket,
  columns,
  members,
  comments,
  linkedDecisions,
  myRole,
  descriptionConflict,
  onClearConflict,
  onMutate,
  onLogDecisionForTicket,
  onOpenDecision,
  onClose,
}: TicketModalProps) {
  const canEdit = myRole !== 'viewer';
  const conflict =
    descriptionConflict && descriptionConflict.ticketId === ticket.id
      ? descriptionConflict
      : null;

  const [titleDraft, setTitleDraft] = useState(ticket.title);
  const [descDraft, setDescDraft] = useState(conflict ? conflict.draftText : ticket.description);
  const [descBaseVersion, setDescBaseVersion] = useState(ticket.descriptionVersion);
  const [descDirty, setDescDirty] = useState(Boolean(conflict));
  const [labelsInput, setLabelsInput] = useState(ticket.labels.join(', '));
  const [commentBody, setCommentBody] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Sync external updates when user isn't actively editing description
  useEffect(() => {
    setTitleDraft(ticket.title);
  }, [ticket.title]);

  useEffect(() => {
    setLabelsInput(ticket.labels.join(', '));
  }, [ticket.labels]);

  useEffect(() => {
    if (!descDirty && !conflict) {
      setDescDraft(ticket.description);
      setDescBaseVersion(ticket.descriptionVersion);
    }
  }, [conflict, descDirty, ticket.description, ticket.descriptionVersion]);

  useEffect(() => {
    if (conflict) {
      setDescDraft(conflict.draftText);
      setDescDirty(true);
    }
  }, [conflict]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const commitTitle = () => {
    const trimmed = titleDraft.trim();
    if (canEdit && trimmed && trimmed !== ticket.title) {
      onMutate({ type: 'ticket.update', payload: { id: ticket.id, fields: { title: trimmed } } });
    } else {
      setTitleDraft(ticket.title);
    }
  };

  const commitLabels = () => {
    if (!canEdit) return;
    const next = labelsInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 10);
    if (next.join(',') !== ticket.labels.join(',')) {
      onMutate({ type: 'ticket.update', payload: { id: ticket.id, fields: { labels: next } } });
    }
  };

  const saveDescription = (overrideVersion?: number) => {
    if (!canEdit) return;
    const baseVersion = overrideVersion ?? descBaseVersion;
    onMutate({
      type: 'ticket.update',
      payload: {
        id: ticket.id,
        fields: {},
        descriptionUpdate: {
          text: descDraft,
          baseVersion,
        },
      },
    });
    setDescDirty(false);
    setDescBaseVersion(baseVersion + 1);
    onClearConflict(ticket.id);
  };

  const loadLatestDescription = () => {
    const latest = conflict ? conflict.serverTicket : ticket;
    setDescDraft(latest.description);
    setDescBaseVersion(latest.descriptionVersion);
    setDescDirty(false);
    onClearConflict(ticket.id);
  };

  const handleAddComment = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = commentBody.trim();
    if (!canEdit || !trimmed) return;
    onMutate({
      type: 'comment.create',
      payload: {
        id: `cmt_${crypto.randomUUID().slice(0, 12)}`,
        ticketId: ticket.id,
        body: trimmed,
      },
    });
    setCommentBody('');
  };

  const handleDelete = () => {
    if (!canEdit) return;
    onMutate({ type: 'ticket.delete', payload: { id: ticket.id } });
    onClose();
  };

  const remoteUpdateDetected =
    descDirty && !conflict && ticket.descriptionVersion !== descBaseVersion;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#1C2430]/35 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Ticket ${ticket.key}`}
      onClick={onClose}
    >
      <div
        className="w-full max-w-[820px] max-h-[90vh] bg-white border border-[#E3E6EB] rounded-lg shadow-[0_20px_50px_rgba(28,36,48,0.18)] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-4 px-6 py-4 border-b border-[#E3E6EB]">
          <div className="flex items-center gap-3 min-w-0">
            <span className="font-mono text-[13px] font-medium tabular-nums text-[#5B6472]">
              {ticket.key}
            </span>
            {myRole === 'viewer' && (
              <span className="text-[12px] text-[#5B6472]">Read-only viewer</span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {canEdit && (
              <button
                type="button"
                onClick={() => onLogDecisionForTicket(ticket.id)}
                className="h-8 px-3 rounded-lg border border-[#E3E6EB] bg-white text-[13px] font-medium text-[#1C2430] hover:border-[#2F6FED] hover:text-[#2F6FED] flex items-center gap-1.5 cursor-pointer"
              >
                <BookOpenCheck className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Log decision</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close ticket dialog"
              className="p-1.5 rounded-lg border border-[#E3E6EB] bg-white text-[#5B6472] hover:text-[#1C2430] hover:border-[#CBD1DB] cursor-pointer"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto grid grid-cols-1 md:grid-cols-[1fr_240px]">
          {/* Left main column */}
          <div className="p-6 space-y-6 md:border-r border-[#E3E6EB]">
            <div>
              {canEdit ? (
                <input
                  type="text"
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onBlur={commitTitle}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.currentTarget.blur();
                  }}
                  aria-label="Ticket title"
                  className="w-full text-[20px] font-semibold leading-snug text-[#1C2430] px-2 -mx-2 py-1 rounded border border-transparent hover:border-[#E3E6EB] focus:border-[#2F6FED] focus:outline-none"
                />
              ) : (
                <h2 className="text-[20px] font-semibold leading-snug text-[#1C2430]">
                  {ticket.title}
                </h2>
              )}
            </div>

            {/* Description with version-checked conflict protection */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label
                  htmlFor="ticket-desc"
                  className="text-[13px] font-semibold text-[#1C2430]"
                >
                  Description
                </label>
                <span className="text-[12px] font-mono tabular-nums text-[#5B6472]">
                  v{ticket.descriptionVersion}
                </span>
              </div>

              {(conflict || remoteUpdateDetected) && (
                <div
                  role="alert"
                  className="p-3 rounded-lg border border-[#E7C68E] bg-[#FFF8EB] space-y-2"
                >
                  <div className="flex items-start gap-2 text-[13px] text-[#92400E]">
                    <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
                    <p>
                      {conflict
                        ? conflict.message
                        : 'A teammate saved a newer version of this description while you were editing. Your draft is still here.'}
                    </p>
                  </div>
                  <div className="p-2.5 rounded border border-[#E3E6EB] bg-white text-[12px] text-[#5B6472] whitespace-pre-wrap">
                    <div className="font-medium text-[#1C2430] mb-1">
                      Latest saved (v{(conflict ? conflict.serverTicket : ticket).descriptionVersion}):
                    </div>
                    {(conflict ? conflict.serverTicket : ticket).description || '(Empty)'}
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <button
                      type="button"
                      onClick={() =>
                        saveDescription(
                          (conflict ? conflict.serverTicket : ticket).descriptionVersion,
                        )
                      }
                      className="h-8 px-3 rounded-lg bg-[#2F6FED] text-white text-[12px] font-medium hover:bg-[#255CD0] cursor-pointer"
                    >
                      Overwrite with my draft
                    </button>
                    <button
                      type="button"
                      onClick={loadLatestDescription}
                      className="h-8 px-3 rounded-lg border border-[#E3E6EB] bg-white text-[12px] font-medium text-[#1C2430] hover:border-[#CBD1DB] cursor-pointer"
                    >
                      Load latest
                    </button>
                  </div>
                </div>
              )}

              <textarea
                id="ticket-desc"
                rows={4}
                readOnly={!canEdit}
                value={descDraft}
                onChange={(e) => {
                  if (!descDirty) setDescBaseVersion(ticket.descriptionVersion);
                  setDescDraft(e.target.value);
                  setDescDirty(true);
                }}
                placeholder={canEdit ? 'Add context, acceptance criteria, or notes...' : 'No description.'}
                className="w-full p-3 rounded-lg border border-[#E3E6EB] bg-white text-[14px] text-[#1C2430] placeholder:text-[#86909F] hover:border-[#CBD1DB] focus:border-[#2F6FED] focus:outline-none read-only:bg-[#F7F8FA]"
              />

              {canEdit && descDirty && !conflict && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => saveDescription()}
                    className="h-8 px-3 rounded-lg bg-[#2F6FED] text-white text-[13px] font-medium hover:bg-[#255CD0] cursor-pointer"
                  >
                    Save description
                  </button>
                  <button
                    type="button"
                    onClick={loadLatestDescription}
                    className="h-8 px-3 rounded-lg border border-[#E3E6EB] bg-white text-[13px] font-medium text-[#5B6472] hover:text-[#1C2430] cursor-pointer"
                  >
                    Discard
                  </button>
                </div>
              )}
            </div>

            {/* Linked decisions */}
            <div className="space-y-2 pt-2 border-t border-[#E3E6EB]">
              <div className="flex items-center justify-between">
                <h3 className="text-[13px] font-semibold text-[#1C2430]">Linked decisions</h3>
                <span className="text-[12px] font-mono tabular-nums text-[#5B6472]">
                  {linkedDecisions.length}
                </span>
              </div>
              {linkedDecisions.length === 0 ? (
                <p className="text-[13px] text-[#5B6472]">
                  No decisions linked to this ticket yet.
                </p>
              ) : (
                <ul className="divide-y divide-[#E3E6EB] border border-[#E3E6EB] rounded-lg">
                  {linkedDecisions.map((d) => (
                    <li key={d.id}>
                      <button
                        type="button"
                        onClick={() => onOpenDecision(d.id)}
                        className="w-full px-3 py-2.5 text-left hover:bg-[#F7F8FA] flex items-center justify-between gap-3 cursor-pointer"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 text-[12px] text-[#5B6472]">
                            <span className="font-mono">{d.key}</span>
                            <span aria-hidden="true">·</span>
                            <span>{d.status === 'replaced' ? 'Replaced' : 'Active'}</span>
                          </div>
                          <div className="text-[13px] font-medium text-[#1C2430] truncate">
                            {d.title}
                          </div>
                        </div>
                        <span className="text-[12px] text-[#2F6FED] shrink-0">View</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* Comments */}
            <div className="space-y-3 pt-2 border-t border-[#E3E6EB]">
              <div className="flex items-center gap-2">
                <MessageSquare className="w-4 h-4 text-[#5B6472]" aria-hidden="true" />
                <h3 className="text-[13px] font-semibold text-[#1C2430]">Comments</h3>
                <span className="text-[12px] font-mono tabular-nums text-[#5B6472]">
                  {comments.length}
                </span>
              </div>

              {comments.length > 0 && (
                <ul className="space-y-3">
                  {comments.map((c) => (
                    <li key={c.id} className="pb-3 border-b border-[#E3E6EB] last:border-b-0">
                      <div className="flex items-center gap-2 text-[12px] text-[#5B6472] mb-1">
                        <span className="font-medium text-[#1C2430]">{c.authorName}</span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">{formatDate(c.createdAt)}</span>
                      </div>
                      <p className="text-[14px] text-[#1C2430] whitespace-pre-wrap">{c.body}</p>
                    </li>
                  ))}
                </ul>
              )}

              {canEdit && (
                <form onSubmit={handleAddComment} className="space-y-2">
                  <textarea
                    rows={2}
                    value={commentBody}
                    onChange={(e) => setCommentBody(e.target.value)}
                    placeholder="Write a comment..."
                    className="w-full p-3 rounded-lg border border-[#E3E6EB] bg-white text-[14px] text-[#1C2430] placeholder:text-[#86909F] hover:border-[#CBD1DB] focus:border-[#2F6FED] focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={!commentBody.trim()}
                    className="h-8 px-3 rounded-lg bg-[#2F6FED] text-white text-[13px] font-medium hover:bg-[#255CD0] disabled:opacity-50 cursor-pointer"
                  >
                    Post comment
                  </button>
                </form>
              )}
            </div>
          </div>

          {/* Right properties column */}
          <aside className="p-6 space-y-5 bg-[#F7F8FA]/50">
            <div>
              <label htmlFor="tkt-col" className="block text-[12px] font-medium text-[#5B6472] mb-1">
                Status column
              </label>
              <select
                id="tkt-col"
                disabled={!canEdit}
                value={ticket.columnId}
                onChange={(e) =>
                  onMutate({
                    type: 'ticket.update',
                    payload: { id: ticket.id, fields: { columnId: e.target.value } },
                  })
                }
                className="w-full h-9 px-2.5 rounded-lg border border-[#E3E6EB] bg-white text-[13px] text-[#1C2430] disabled:bg-[#F0F2F5] cursor-pointer"
              >
                {columns.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="tkt-prio" className="block text-[12px] font-medium text-[#5B6472] mb-1">
                Priority
              </label>
              <select
                id="tkt-prio"
                disabled={!canEdit}
                value={ticket.priority}
                onChange={(e) =>
                  onMutate({
                    type: 'ticket.update',
                    payload: { id: ticket.id, fields: { priority: e.target.value as Priority } },
                  })
                }
                className="w-full h-9 px-2.5 rounded-lg border border-[#E3E6EB] bg-white text-[13px] text-[#1C2430] disabled:bg-[#F0F2F5] cursor-pointer"
              >
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="urgent">Urgent</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="tkt-assignee"
                className="block text-[12px] font-medium text-[#5B6472] mb-1"
              >
                Assignee
              </label>
              <select
                id="tkt-assignee"
                disabled={!canEdit}
                value={ticket.assigneeId || ''}
                onChange={(e) =>
                  onMutate({
                    type: 'ticket.update',
                    payload: { id: ticket.id, fields: { assigneeId: e.target.value || null } },
                  })
                }
                className="w-full h-9 px-2.5 rounded-lg border border-[#E3E6EB] bg-white text-[13px] text-[#1C2430] disabled:bg-[#F0F2F5] cursor-pointer"
              >
                <option value="">Unassigned</option>
                {members.map((m) => (
                  <option key={m.userId} value={m.userId}>
                    {m.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="tkt-labels"
                className="block text-[12px] font-medium text-[#5B6472] mb-1"
              >
                Labels (comma separated)
              </label>
              <input
                id="tkt-labels"
                type="text"
                readOnly={!canEdit}
                value={labelsInput}
                onChange={(e) => setLabelsInput(e.target.value)}
                onBlur={commitLabels}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                }}
                placeholder="frontend, sync"
                className="w-full h-9 px-2.5 rounded-lg border border-[#E3E6EB] bg-white text-[13px] text-[#1C2430] placeholder:text-[#86909F] read-only:bg-[#F0F2F5]"
              />
            </div>

            <div className="pt-4 border-t border-[#E3E6EB] space-y-1 text-[12px] text-[#5B6472]">
              <div>Created {formatDate(ticket.createdAt)}</div>
              <div>Updated {formatDate(ticket.updatedAt)}</div>
            </div>

            {canEdit && (
              <div className="pt-2">
                {confirmDelete ? (
                  <div className="space-y-2">
                    <p className="text-[12px] text-[#991B1B]">Delete {ticket.key} permanently?</p>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleDelete}
                        className="h-8 px-3 rounded-lg bg-[#B91C1C] text-white text-[12px] font-medium hover:bg-[#991B1B] cursor-pointer"
                      >
                        Delete
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDelete(false)}
                        className="h-8 px-3 rounded-lg border border-[#E3E6EB] bg-white text-[12px] font-medium text-[#5B6472] cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(true)}
                    className="h-8 px-3 rounded-lg border border-[#E3E6EB] bg-white text-[12px] font-medium text-[#B91C1C] hover:border-[#F3C6C6] hover:bg-[#FDF2F2] flex items-center gap-1.5 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Delete ticket</span>
                  </button>
                )}
              </div>
            )}
          </aside>
        </div>
      </div>
    </div>
  );
}
