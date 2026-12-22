import React, { useMemo, useState } from 'react';
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCorners,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  horizontalListSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { GripVertical, Plus, Trash2, Check, X, Pencil } from 'lucide-react';
import { generateKeyBetween, sortByPosition } from '../../shared/fractional';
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

interface BoardViewProps {
  columns: Column[];
  tickets: Ticket[];
  comments: TicketComment[];
  decisions: Decision[];
  members: TeamMember[];
  myRole: Role;
  searchQuery: string;
  priorityFilter: Priority | 'all';
  onMutate: (action: MutationAction) => void;
  onSelectTicket: (ticketId: string) => void;
  onReadOnlyAttempt: () => void;
}

const PRIORITY_LABEL: Record<Priority, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  urgent: 'Urgent',
};

const PRIORITY_TEXT_CLASS: Record<Priority, string> = {
  low: 'text-[#5B6472]',
  medium: 'text-[#1C2430]',
  high: 'text-[#B45309]',
  urgent: 'text-[#B91C1C]',
};

function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().slice(0, 12)}`;
}

function TicketCardContent({
  ticket,
  commentCount,
  decisionCount,
  assigneeName,
}: {
  ticket: Ticket;
  commentCount: number;
  decisionCount: number;
  assigneeName: string | null;
}) {
  const metaParts: string[] = [PRIORITY_LABEL[ticket.priority]];
  if (assigneeName) metaParts.push(assigneeName.split(' ')[0]);
  if (commentCount > 0) metaParts.push(`${commentCount} ${commentCount === 1 ? 'note' : 'notes'}`);
  if (decisionCount > 0)
    metaParts.push(`${decisionCount} ${decisionCount === 1 ? 'decision' : 'decisions'}`);

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-[12px] tabular-nums text-[#5B6472]">{ticket.key}</span>
        {ticket.labels.length > 0 && (
          <span className="text-[12px] text-[#5B6472] truncate max-w-[160px]">
            {ticket.labels.join(' · ')}
          </span>
        )}
      </div>

      <p className="text-[14px] font-medium leading-[1.4] text-[#1C2430] break-words">
        {ticket.title}
      </p>

      <div className="flex items-center flex-wrap gap-x-1.5 gap-y-0.5 text-[12px] text-[#5B6472]">
        <span className={PRIORITY_TEXT_CLASS[ticket.priority]}>{metaParts[0]}</span>
        {metaParts.slice(1).map((part, idx) => (
          <React.Fragment key={idx}>
            <span aria-hidden="true" className="text-[#CBD1DB]">
              ·
            </span>
            <span className="tabular-nums">{part}</span>
          </React.Fragment>
        ))}
      </div>
    </div>
  );
}

function SortableTicketCard({
  ticket,
  commentCount,
  decisionCount,
  assigneeName,
  disabled,
  onClick,
}: {
  ticket: Ticket;
  commentCount: number;
  decisionCount: number;
  assigneeName: string | null;
  disabled: boolean;
  onClick: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: ticket.id,
    data: { type: 'ticket', ticket },
    disabled,
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      {...attributes}
      {...listeners}
      className={isDragging ? 'opacity-35' : ''}
    >
      <button
        type="button"
        onClick={onClick}
        className="w-full text-left p-4 flat-card-interactive cursor-pointer focus-visible:outline-2 focus-visible:outline-[#2F6FED]"
      >
        <TicketCardContent
          ticket={ticket}
          commentCount={commentCount}
          decisionCount={decisionCount}
          assigneeName={assigneeName}
        />
      </button>
    </div>
  );
}

function SortableColumn({
  column,
  tickets,
  totalColumns,
  commentsByTicket,
  decisionsByTicket,
  membersById,
  canEdit,
  onOpenTicket,
  onRename,
  onDelete,
  onQuickAddTicket,
}: {
  column: Column;
  tickets: Ticket[];
  totalColumns: number;
  commentsByTicket: Map<string, number>;
  decisionsByTicket: Map<string, number>;
  membersById: Map<string, TeamMember>;
  canEdit: boolean;
  onOpenTicket: (ticketId: string) => void;
  onRename: (columnId: string, title: string) => void;
  onDelete: (columnId: string) => void;
  onQuickAddTicket: (columnId: string, title: string) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging, isOver } =
    useSortable({
      id: column.id,
      data: { type: 'column', column },
      disabled: !canEdit,
    });

  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(column.title);
  const [addingTicket, setAddingTicket] = useState(false);
  const [ticketDraft, setTicketDraft] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);

  const style = {
    transform: CSS.Translate.toString(transform),
    transition,
  };

  const commitRename = () => {
    const trimmed = titleDraft.trim();
    if (trimmed && trimmed !== column.title) {
      onRename(column.id, trimmed);
    } else {
      setTitleDraft(column.title);
    }
    setEditingTitle(false);
  };

  const commitNewTicket = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = ticketDraft.trim();
    if (!trimmed) return;
    onQuickAddTicket(column.id, trimmed);
    setTicketDraft('');
    setAddingTicket(false);
  };

  return (
    <section
      ref={setNodeRef}
      style={style}
      aria-label={`${column.title} column`}
      className={`w-[312px] shrink-0 flex flex-col max-h-full rounded-lg border p-3 transition-colors ${
        isOver ? 'border-[#2F6FED] bg-[#EEF3FE]/50' : 'border-[#E3E6EB] bg-[#F0F2F5]/75'
      } ${isDragging ? 'opacity-50' : ''}`}
    >
      {/* Column header */}
      <div className="flex items-center justify-between gap-2 px-1 pb-3">
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          {canEdit && (
            <button
              type="button"
              {...attributes}
              {...listeners}
              aria-label={`Reorder ${column.title} column`}
              className="p-1 -ml-1 rounded text-[#6E7785] hover:text-[#1C2430] hover:bg-white/70 cursor-grab active:cursor-grabbing shrink-0"
            >
              <GripVertical className="w-4 h-4" aria-hidden="true" />
            </button>
          )}

          {editingTitle ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                commitRename();
              }}
              className="flex items-center gap-1 flex-1 min-w-0"
            >
              <input
                type="text"
                autoFocus
                value={titleDraft}
                onChange={(e) => setTitleDraft(e.target.value)}
                onBlur={commitRename}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setTitleDraft(column.title);
                    setEditingTitle(false);
                  }
                }}
                aria-label="Rename column"
                className="flex-1 min-w-0 h-7 px-2 rounded border border-[#2F6FED] bg-white text-[14px] font-semibold text-[#1C2430] focus:outline-none"
              />
            </form>
          ) : (
            <h2
              onDoubleClick={() => {
                if (canEdit) {
                  setTitleDraft(column.title);
                  setEditingTitle(true);
                }
              }}
              className="text-[14px] font-semibold text-[#1C2430] truncate"
            >
              {column.title}
            </h2>
          )}
          <span className="text-[12px] font-mono tabular-nums text-[#5B6472] shrink-0">
            {tickets.length}
          </span>
        </div>

        {canEdit && !editingTitle && (
          <div className="flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                setTitleDraft(column.title);
                setEditingTitle(true);
              }}
              aria-label={`Rename ${column.title}`}
              className="p-1.5 rounded text-[#5B6472] hover:text-[#1C2430] hover:bg-white cursor-pointer"
            >
              <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
            {totalColumns > 1 &&
              (confirmDelete ? (
                <div className="flex items-center gap-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      onDelete(column.id);
                      setConfirmDelete(false);
                    }}
                    aria-label={`Confirm delete ${column.title}`}
                    className="p-1.5 rounded text-[#B91C1C] hover:bg-[#FDF2F2] cursor-pointer"
                  >
                    <Check className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(false)}
                    aria-label="Cancel delete"
                    className="p-1.5 rounded text-[#5B6472] hover:bg-white cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  aria-label={`Delete ${column.title}`}
                  className="p-1.5 rounded text-[#5B6472] hover:text-[#B91C1C] hover:bg-white cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              ))}
          </div>
        )}
      </div>

      {/* Cards list */}
      <div className="flex-1 overflow-y-auto space-y-2 pr-0.5 min-h-[72px]">
        <SortableContext items={tickets.map((t) => t.id)} strategy={verticalListSortingStrategy}>
          {tickets.map((ticket) => (
            <SortableTicketCard
              key={ticket.id}
              ticket={ticket}
              commentCount={commentsByTicket.get(ticket.id) || 0}
              decisionCount={decisionsByTicket.get(ticket.id) || 0}
              assigneeName={ticket.assigneeId ? membersById.get(ticket.assigneeId)?.name || null : null}
              disabled={!canEdit}
              onClick={() => onOpenTicket(ticket.id)}
            />
          ))}
        </SortableContext>

        {tickets.length === 0 && !addingTicket && (
          <div className="py-6 px-3 text-center text-[13px] text-[#5B6472]">
            No tickets here yet.
          </div>
        )}
      </div>

      {/* Quick add ticket */}
      {canEdit && (
        <div className="pt-3">
          {addingTicket ? (
            <form onSubmit={commitNewTicket} className="space-y-2">
              <textarea
                autoFocus
                rows={2}
                value={ticketDraft}
                onChange={(e) => setTicketDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    commitNewTicket(e);
                  }
                  if (e.key === 'Escape') {
                    setAddingTicket(false);
                    setTicketDraft('');
                  }
                }}
                placeholder="What needs to be done?"
                className="w-full p-3 rounded-lg bg-white border border-[#2F6FED] text-[14px] text-[#1C2430] placeholder:text-[#86909F] resize-none focus:outline-none"
              />
              <div className="flex items-center gap-2">
                <button
                  type="submit"
                  className="h-8 px-3 rounded-lg bg-[#2F6FED] text-white text-[13px] font-medium hover:bg-[#255CD0] active:shadow-none cursor-pointer"
                >
                  Add ticket
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAddingTicket(false);
                    setTicketDraft('');
                  }}
                  className="h-8 px-3 rounded-lg border border-[#E3E6EB] bg-white text-[13px] font-medium text-[#5B6472] hover:text-[#1C2430] hover:border-[#CBD1DB] cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <button
              type="button"
              onClick={() => setAddingTicket(true)}
              className="w-full h-9 px-3 rounded-lg border border-[#E3E6EB] bg-white text-[13px] font-medium text-[#1C2430] hover:border-[#CBD1DB] hover:bg-[#FCFDFE] active:shadow-none shadow-[0_1px_2px_rgba(28,36,48,0.03)] flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4 text-[#5B6472]" aria-hidden="true" />
              <span>Add ticket</span>
            </button>
          )}
        </div>
      )}
    </section>
  );
}

export function BoardView({
  columns,
  tickets,
  comments,
  decisions,
  members,
  myRole,
  searchQuery,
  priorityFilter,
  onMutate,
  onSelectTicket,
  onReadOnlyAttempt,
}: BoardViewProps) {
  const canEdit = myRole !== 'viewer';
  const [activeId, setActiveId] = useState<string | null>(null);
  const [activeType, setActiveType] = useState<'ticket' | 'column' | null>(null);
  const [addingColumn, setAddingColumn] = useState(false);
  const [newColumnTitle, setNewColumnTitle] = useState('');

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const orderedColumns = useMemo(() => sortByPosition(columns), [columns]);
  const membersById = useMemo(() => new Map(members.map((m) => [m.userId, m])), [members]);

  const commentsByTicket = useMemo(() => {
    const map = new Map<string, number>();
    for (const c of comments) map.set(c.ticketId, (map.get(c.ticketId) || 0) + 1);
    return map;
  }, [comments]);

  const decisionsByTicket = useMemo(() => {
    const map = new Map<string, number>();
    for (const d of decisions) {
      for (const tid of d.linkedTicketIds) {
        map.set(tid, (map.get(tid) || 0) + 1);
      }
    }
    return map;
  }, [decisions]);

  const filteredTickets = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return sortByPosition(
      tickets.filter((t) => {
        if (priorityFilter !== 'all' && t.priority !== priorityFilter) return false;
        if (!q) return true;
        return (
          t.title.toLowerCase().includes(q) ||
          t.key.toLowerCase().includes(q) ||
          t.labels.some((l) => l.toLowerCase().includes(q))
        );
      }),
    );
  }, [priorityFilter, searchQuery, tickets]);

  const ticketsByColumn = useMemo(() => {
    const map = new Map<string, Ticket[]>();
    for (const c of orderedColumns) map.set(c.id, []);
    for (const t of filteredTickets) {
      const list = map.get(t.columnId);
      if (list) list.push(t);
    }
    return map;
  }, [filteredTickets, orderedColumns]);

  const activeTicket =
    activeType === 'ticket' ? tickets.find((t) => t.id === activeId) || null : null;
  const activeColumn =
    activeType === 'column' ? orderedColumns.find((c) => c.id === activeId) || null : null;

  const handleDragStart = (event: DragStartEvent) => {
    if (!canEdit) {
      onReadOnlyAttempt();
      return;
    }
    const type = event.active.data.current?.type as 'ticket' | 'column' | undefined;
    setActiveId(String(event.active.id));
    setActiveType(type || null);
  };

  const handleDragOver = (_event: DragOverEvent) => {
    // Visual drop highlight is handled by useSortable isOver on columns
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    setActiveId(null);
    setActiveType(null);
    if (!canEdit || !over || active.id === over.id) return;

    const draggedType = active.data.current?.type as 'ticket' | 'column' | undefined;

    if (draggedType === 'column') {
      const oldIdx = orderedColumns.findIndex((c) => c.id === active.id);
      const newIdx = orderedColumns.findIndex((c) => c.id === over.id);
      if (oldIdx === -1 || newIdx === -1 || oldIdx === newIdx) return;

      const without = orderedColumns.filter((c) => c.id !== active.id);
      const prev = newIdx > 0 ? without[newIdx - 1]?.position : null;
      const next = newIdx < without.length ? without[newIdx]?.position : null;
      const position = generateKeyBetween(prev, next);

      onMutate({
        type: 'column.reorder',
        payload: { id: String(active.id), position },
      });
      return;
    }

    if (draggedType === 'ticket') {
      const ticket = tickets.find((t) => t.id === active.id);
      if (!ticket) return;

      const overId = String(over.id);
      const overColumn = orderedColumns.find((c) => c.id === overId);
      const overTicket = tickets.find((t) => t.id === overId);

      const targetColumnId = overColumn ? overColumn.id : overTicket?.columnId || ticket.columnId;
      const targetList = sortByPosition(
        tickets.filter((t) => t.columnId === targetColumnId && t.id !== ticket.id),
      );

      let insertIdx = targetList.length;
      if (overTicket) {
        const idx = targetList.findIndex((t) => t.id === overTicket.id);
        if (idx !== -1) insertIdx = idx;
      }

      const prevPos = insertIdx > 0 ? targetList[insertIdx - 1]?.position : null;
      const nextPos = insertIdx < targetList.length ? targetList[insertIdx]?.position : null;
      const position = generateKeyBetween(prevPos, nextPos);

      onMutate({
        type: 'ticket.update',
        payload: {
          id: ticket.id,
          fields: {
            columnId: targetColumnId,
            position,
          },
        },
      });
    }
  };

  const handleQuickAddTicket = (columnId: string, title: string) => {
    const colTickets = sortByPosition(tickets.filter((t) => t.columnId === columnId));
    const lastPos = colTickets.length > 0 ? colTickets[colTickets.length - 1].position : null;
    onMutate({
      type: 'ticket.create',
      payload: {
        id: makeId('tkt'),
        title,
        description: '',
        columnId,
        position: generateKeyBetween(lastPos, null),
        assigneeId: null,
        priority: 'medium',
        labels: [],
      },
    });
  };

  const handleCreateColumn = (e: React.FormEvent) => {
    e.preventDefault();
    const title = newColumnTitle.trim();
    if (!title) return;
    const lastPos =
      orderedColumns.length > 0 ? orderedColumns[orderedColumns.length - 1].position : null;
    onMutate({
      type: 'column.create',
      payload: {
        id: makeId('col'),
        title,
        position: generateKeyBetween(lastPos, null),
      },
    });
    setNewColumnTitle('');
    setAddingColumn(false);
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCorners}
      onDragStart={handleDragStart}
      onDragOver={handleDragOver}
      onDragEnd={handleDragEnd}
    >
      <div className="flex-1 overflow-x-auto overflow-y-hidden board-scroll px-6 pb-6 pt-2">
        <div className="flex items-start gap-4 h-full min-w-max">
          <SortableContext
            items={orderedColumns.map((c) => c.id)}
            strategy={horizontalListSortingStrategy}
          >
            {orderedColumns.map((col) => (
              <SortableColumn
                key={col.id}
                column={col}
                tickets={ticketsByColumn.get(col.id) || []}
                totalColumns={orderedColumns.length}
                commentsByTicket={commentsByTicket}
                decisionsByTicket={decisionsByTicket}
                membersById={membersById}
                canEdit={canEdit}
                onOpenTicket={onSelectTicket}
                onRename={(id, title) => onMutate({ type: 'column.rename', payload: { id, title } })}
                onDelete={(id) => onMutate({ type: 'column.delete', payload: { id } })}
                onQuickAddTicket={handleQuickAddTicket}
              />
            ))}
          </SortableContext>

          {/* Add column */}
          {canEdit && (
            <div className="w-[264px] shrink-0">
              {addingColumn ? (
                <form onSubmit={handleCreateColumn} className="flat-card p-3 space-y-2">
                  <input
                    type="text"
                    autoFocus
                    value={newColumnTitle}
                    onChange={(e) => setNewColumnTitle(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        setAddingColumn(false);
                        setNewColumnTitle('');
                      }
                    }}
                    placeholder="Column title"
                    className="w-full h-9 px-3 rounded-lg border border-[#2F6FED] bg-white text-[14px] text-[#1C2430] placeholder:text-[#86909F] focus:outline-none"
                  />
                  <div className="flex items-center gap-2">
                    <button
                      type="submit"
                      className="h-8 px-3 rounded-lg bg-[#2F6FED] text-white text-[13px] font-medium hover:bg-[#255CD0] cursor-pointer"
                    >
                      Add column
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAddingColumn(false);
                        setNewColumnTitle('');
                      }}
                      className="h-8 px-3 rounded-lg border border-[#E3E6EB] bg-white text-[13px] font-medium text-[#5B6472] hover:text-[#1C2430] cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              ) : (
                <button
                  type="button"
                  onClick={() => setAddingColumn(true)}
                  className="w-full h-11 px-4 rounded-lg border border-[#CBD1DB] bg-white text-[14px] font-medium text-[#1C2430] hover:border-[#2F6FED] hover:text-[#2F6FED] active:shadow-none shadow-[0_1px_2px_rgba(28,36,48,0.03)] flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Plus className="w-4 h-4" aria-hidden="true" />
                  <span>Add column</span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      <DragOverlay>
        {activeTicket ? (
          <div className="w-[288px] p-4 flat-card-dragging">
            <TicketCardContent
              ticket={activeTicket}
              commentCount={commentsByTicket.get(activeTicket.id) || 0}
              decisionCount={decisionsByTicket.get(activeTicket.id) || 0}
              assigneeName={
                activeTicket.assigneeId
                  ? membersById.get(activeTicket.assigneeId)?.name || null
                  : null
              }
            />
          </div>
        ) : activeColumn ? (
          <div className="w-[312px] p-3 flat-card-dragging">
            <div className="text-[14px] font-semibold text-[#1C2430] px-1">
              {activeColumn.title}
            </div>
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}
