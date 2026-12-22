import { sortByPosition } from '../../shared/fractional';
import type {
  Column,
  Decision,
  MutationAction,
  ProjectSnapshot,
  SyncEvent,
  Ticket,
  TicketComment,
} from '../../shared/types';

/**
 * Pure, idempotent state transitions for optimistic updates and server events.
 * Duplicate creates are ignored by ID so replays and reconnects never duplicate rows.
 */
export function applyOptimisticAction(
  state: ProjectSnapshot,
  action: MutationAction,
  actor: { id: string; name: string },
  keyPrefix: string,
): ProjectSnapshot {
  const now = new Date().toISOString();

  switch (action.type) {
    case 'column.create': {
      if (state.columns.some((c) => c.id === action.payload.id)) return state;
      const col: Column = {
        id: action.payload.id,
        title: action.payload.title.trim(),
        position: action.payload.position,
        createdAt: now,
        updatedAt: now,
      };
      return { ...state, columns: sortByPosition([...state.columns, col]) };
    }

    case 'column.rename':
      return {
        ...state,
        columns: state.columns.map((c) =>
          c.id === action.payload.id ? { ...c, title: action.payload.title.trim(), updatedAt: now } : c,
        ),
      };

    case 'column.reorder':
      return {
        ...state,
        columns: sortByPosition(
          state.columns.map((c) =>
            c.id === action.payload.id ? { ...c, position: action.payload.position, updatedAt: now } : c,
          ),
        ),
      };

    case 'column.delete': {
      const target =
        action.payload.moveTicketsToColumnId ||
        state.columns.find((c) => c.id !== action.payload.id)?.id;
      return {
        ...state,
        columns: state.columns.filter((c) => c.id !== action.payload.id),
        tickets: target
          ? state.tickets.map((t) =>
              t.columnId === action.payload.id ? { ...t, columnId: target, updatedAt: now } : t,
            )
          : state.tickets,
      };
    }

    case 'ticket.create': {
      if (state.tickets.some((t) => t.id === action.payload.id)) return state;
      const ticket: Ticket = {
        id: action.payload.id,
        key: `${keyPrefix}-…`,
        title: action.payload.title.trim(),
        description: action.payload.description || '',
        descriptionVersion: 1,
        columnId: action.payload.columnId,
        position: action.payload.position,
        assigneeId: action.payload.assigneeId,
        priority: action.payload.priority,
        labels: action.payload.labels,
        createdBy: actor.id,
        createdAt: now,
        updatedAt: now,
      };
      return { ...state, tickets: sortByPosition([...state.tickets, ticket]) };
    }

    case 'ticket.update': {
      return {
        ...state,
        tickets: sortByPosition(
          state.tickets.map((t) => {
            if (t.id !== action.payload.id) return t;
            const next: Ticket = {
              ...t,
              ...action.payload.fields,
              updatedAt: now,
            };
            if (action.payload.descriptionUpdate) {
              next.description = action.payload.descriptionUpdate.text;
              next.descriptionVersion = action.payload.descriptionUpdate.baseVersion + 1;
            }
            return next;
          }),
        ),
      };
    }

    case 'ticket.delete':
      return {
        ...state,
        tickets: state.tickets.filter((t) => t.id !== action.payload.id),
        comments: state.comments.filter((c) => c.ticketId !== action.payload.id),
        decisions: state.decisions.map((d) => ({
          ...d,
          linkedTicketIds: d.linkedTicketIds.filter((id) => id !== action.payload.id),
        })),
      };

    case 'comment.create': {
      if (state.comments.some((c) => c.id === action.payload.id)) return state;
      const comment: TicketComment = {
        id: action.payload.id,
        ticketId: action.payload.ticketId,
        authorId: actor.id,
        authorName: actor.name,
        body: action.payload.body.trim(),
        createdAt: now,
      };
      return { ...state, comments: [...state.comments, comment] };
    }

    case 'decision.create': {
      if (state.decisions.some((d) => d.id === action.payload.id)) return state;
      const dec: Decision = {
        id: action.payload.id,
        key: 'DEC-…',
        title: action.payload.title.trim(),
        decisionText: action.payload.decisionText.trim(),
        rationale: (action.payload.rationale || '').trim(),
        status: 'active',
        authorId: actor.id,
        authorName: actor.name,
        createdAt: now,
        replacesId: null,
        replacedById: null,
        linkedTicketIds: action.payload.linkedTicketIds || [],
      };
      return { ...state, decisions: [dec, ...state.decisions] };
    }

    case 'decision.replace': {
      const n = action.payload.newDecision;
      if (state.decisions.some((d) => d.id === n.id)) return state;
      const newDec: Decision = {
        id: n.id,
        key: 'DEC-…',
        title: n.title.trim(),
        decisionText: n.decisionText.trim(),
        rationale: (n.rationale || '').trim(),
        status: 'active',
        authorId: actor.id,
        authorName: actor.name,
        createdAt: now,
        replacesId: action.payload.oldDecisionId,
        replacedById: null,
        linkedTicketIds: n.linkedTicketIds || [],
      };
      return {
        ...state,
        decisions: [
          newDec,
          ...state.decisions.map((d) =>
            d.id === action.payload.oldDecisionId
              ? { ...d, status: 'replaced' as const, replacedById: n.id }
              : d,
          ),
        ],
      };
    }
  }
}

export function applySyncEvent(state: ProjectSnapshot, event: SyncEvent): ProjectSnapshot {
  const payload = event.payload as Record<string, unknown>;
  const nextSeq = Math.max(state.seq, event.seq);

  switch (event.actionType) {
    case 'column.created': {
      const col: Column = {
        id: String(payload['id']),
        title: String(payload['title']),
        position: String(payload['position']),
        createdAt: String(payload['createdAt']),
        updatedAt: String(payload['updatedAt']),
      };
      const exists = state.columns.some((c) => c.id === col.id);
      return {
        ...state,
        seq: nextSeq,
        columns: sortByPosition(
          exists ? state.columns.map((c) => (c.id === col.id ? col : c)) : [...state.columns, col],
        ),
      };
    }

    case 'column.updated': {
      const id = String(payload['id']);
      return {
        ...state,
        seq: nextSeq,
        columns: sortByPosition(
          state.columns.map((c) =>
            c.id === id
              ? {
                  ...c,
                  ...(payload['title'] !== undefined ? { title: String(payload['title']) } : {}),
                  ...(payload['position'] !== undefined
                    ? { position: String(payload['position']) }
                    : {}),
                  updatedAt: String(payload['updatedAt'] || c.updatedAt),
                }
              : c,
          ),
        ),
      };
    }

    case 'column.deleted': {
      const id = String(payload['id']);
      const targetId = String(payload['moveTicketsToColumnId']);
      return {
        ...state,
        seq: nextSeq,
        columns: state.columns.filter((c) => c.id !== id),
        tickets: state.tickets.map((t) =>
          t.columnId === id
            ? { ...t, columnId: targetId, updatedAt: String(payload['updatedAt'] || t.updatedAt) }
            : t,
        ),
      };
    }

    case 'ticket.created': {
      const ticket = payload['ticket'] as Ticket;
      const exists = state.tickets.some((t) => t.id === ticket.id);
      return {
        ...state,
        seq: nextSeq,
        tickets: sortByPosition(
          exists
            ? state.tickets.map((t) => (t.id === ticket.id ? ticket : t))
            : [...state.tickets, ticket],
        ),
      };
    }

    case 'ticket.updated': {
      const id = String(payload['id']);
      const fields = (payload['fields'] || {}) as Partial<Ticket>;
      return {
        ...state,
        seq: nextSeq,
        tickets: sortByPosition(
          state.tickets.map((t) => {
            if (t.id !== id) return t;
            const updated: Ticket = {
              ...t,
              ...fields,
              updatedAt: String(payload['updatedAt'] || t.updatedAt),
            };
            if (payload['description'] !== undefined) {
              updated.description = String(payload['description']);
            }
            if (payload['descriptionVersion'] !== undefined) {
              updated.descriptionVersion = Number(payload['descriptionVersion']);
            }
            return updated;
          }),
        ),
      };
    }

    case 'ticket.deleted': {
      const id = String(payload['id']);
      return {
        ...state,
        seq: nextSeq,
        tickets: state.tickets.filter((t) => t.id !== id),
        comments: state.comments.filter((c) => c.ticketId !== id),
        decisions: state.decisions.map((d) => ({
          ...d,
          linkedTicketIds: d.linkedTicketIds.filter((tid) => tid !== id),
        })),
      };
    }

    case 'comment.created': {
      const comment = payload['comment'] as TicketComment;
      const exists = state.comments.some((c) => c.id === comment.id);
      return {
        ...state,
        seq: nextSeq,
        comments: exists
          ? state.comments.map((c) => (c.id === comment.id ? comment : c))
          : [...state.comments, comment],
      };
    }

    case 'decision.created': {
      const decision = payload['decision'] as Decision;
      const exists = state.decisions.some((d) => d.id === decision.id);
      return {
        ...state,
        seq: nextSeq,
        decisions: exists
          ? state.decisions.map((d) => (d.id === decision.id ? decision : d))
          : [decision, ...state.decisions],
      };
    }

    case 'decision.replaced': {
      const oldDecision = payload['oldDecision'] as Decision;
      const newDecision = payload['newDecision'] as Decision;
      const exists = state.decisions.some((d) => d.id === newDecision.id);
      const updatedList = state.decisions.map((d) => {
        if (d.id === oldDecision.id) return oldDecision;
        if (d.id === newDecision.id) return newDecision;
        return d;
      });
      return {
        ...state,
        seq: nextSeq,
        decisions: exists ? updatedList : [newDecision, ...updatedList],
      };
    }

    case 'board.imported': {
      const columns = Array.isArray(payload['columns'])
        ? sortByPosition(payload['columns'] as Column[])
        : state.columns;
      const tickets = Array.isArray(payload['tickets'])
        ? sortByPosition(payload['tickets'] as Ticket[])
        : state.tickets;
      const validTicketIds = new Set(tickets.map((t) => t.id));
      return {
        ...state,
        seq: nextSeq,
        columns,
        tickets,
        comments: state.comments.filter((c) => validTicketIds.has(c.ticketId)),
        decisions: state.decisions.map((d) => ({
          ...d,
          linkedTicketIds: d.linkedTicketIds.filter((tid) => validTicketIds.has(tid)),
        })),
      };
    }

    default:
      return { ...state, seq: nextSeq };
  }
}
