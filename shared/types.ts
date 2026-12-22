export type Role = 'owner' | 'member' | 'viewer';
export type Priority = 'low' | 'medium' | 'high' | 'urgent';
export type DecisionStatus = 'active' | 'replaced';

export interface User {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  provider: 'github' | 'email';
  createdAt: string;
}

export interface Team {
  id: string;
  name: string;
  role: Role;
  memberCount: number;
  isPersonal: boolean;
  createdAt: string;
}

export interface TeamMember {
  userId: string;
  name: string;
  email: string;
  avatarUrl: string | null;
  role: Role;
  joinedAt: string;
}

export interface TeamInvite {
  id: string;
  teamId: string;
  email: string;
  role: Role;
  token: string;
  invitedBy: string;
  invitedByName: string;
  createdAt: string;
  acceptedAt: string | null;
}

export interface ProjectSummary {
  id: string;
  teamId: string;
  teamName: string;
  name: string;
  keyPrefix: string;
  role: Role;
  createdAt: string;
}

export interface Column {
  id: string;
  title: string;
  position: string;
  createdAt: string;
  updatedAt: string;
}

export interface Ticket {
  id: string;
  key: string;
  title: string;
  description: string;
  descriptionVersion: number;
  columnId: string;
  position: string;
  assigneeId: string | null;
  priority: Priority;
  labels: string[];
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface TicketComment {
  id: string;
  ticketId: string;
  authorId: string;
  authorName: string;
  body: string;
  createdAt: string;
}

export interface Decision {
  id: string;
  key: string;
  title: string;
  decisionText: string;
  rationale: string;
  status: DecisionStatus;
  authorId: string;
  authorName: string;
  createdAt: string;
  replacesId: string | null;
  replacedById: string | null;
  linkedTicketIds: string[];
}

export interface ProjectSnapshot {
  projectId: string;
  seq: number;
  columns: Column[];
  tickets: Ticket[];
  comments: TicketComment[];
  decisions: Decision[];
  members: TeamMember[];
  myRole: Role;
  onlineUserIds: string[];
}

export type MutationAction =
  | { type: 'column.create'; payload: { id: string; title: string; position: string } }
  | { type: 'column.rename'; payload: { id: string; title: string } }
  | { type: 'column.reorder'; payload: { id: string; position: string } }
  | { type: 'column.delete'; payload: { id: string; moveTicketsToColumnId?: string } }
  | {
      type: 'ticket.create';
      payload: {
        id: string;
        title: string;
        description: string;
        columnId: string;
        position: string;
        assigneeId: string | null;
        priority: Priority;
        labels: string[];
      };
    }
  | {
      type: 'ticket.update';
      payload: {
        id: string;
        fields: Partial<{
          title: string;
          columnId: string;
          position: string;
          assigneeId: string | null;
          priority: Priority;
          labels: string[];
        }>;
        descriptionUpdate?: {
          text: string;
          baseVersion: number;
        };
      };
    }
  | { type: 'ticket.delete'; payload: { id: string } }
  | {
      type: 'comment.create';
      payload: { id: string; ticketId: string; body: string };
    }
  | {
      type: 'decision.create';
      payload: {
        id: string;
        title: string;
        decisionText: string;
        rationale: string;
        linkedTicketIds: string[];
      };
    }
  | {
      type: 'decision.replace';
      payload: {
        oldDecisionId: string;
        newDecision: {
          id: string;
          title: string;
          decisionText: string;
          rationale: string;
          linkedTicketIds: string[];
        };
      };
    };

export interface SyncEvent {
  seq: number;
  mutationId: string;
  actorId: string;
  actorName: string;
  actionType: string;
  payload: unknown;
  createdAt: string;
}

export type ClientWsMessage =
  | {
      type: 'mutate';
      mutationId: string;
      action: MutationAction;
    }
  | {
      type: 'sync_request';
      lastSeq: number;
    }
  | {
      type: 'ping';
    };

export type CsvImportMode = 'append' | 'overwrite_columns' | 'overwrite_board';

export interface CsvImportTicketInput {
  title: string;
  description?: string;
  columnTitle: string;
  priority?: Priority;
  labels?: string[];
  assigneeId?: string | null;
}

export interface CsvImportRequest {
  mutationId?: string;
  mode: CsvImportMode;
  tickets: CsvImportTicketInput[];
}

export interface CsvImportResult {
  ok: boolean;
  mode: CsvImportMode;
  importedCount: number;
  createdColumnsCount: number;
  removedTicketsCount: number;
  snapshot: ProjectSnapshot;
}

export type ServerWsMessage =
  | {
      type: 'snapshot';
      snapshot: ProjectSnapshot;
    }
  | {
      type: 'events_replay';
      events: SyncEvent[];
      currentSeq: number;
    }
  | {
      type: 'event';
      event: SyncEvent;
    }
  | {
      type: 'mutation_ack';
      mutationId: string;
      ok: boolean;
      seq?: number;
      duplicate?: boolean;
      code?: 'FORBIDDEN' | 'CONFLICT_DESCRIPTION' | 'NOT_FOUND' | 'INVALID';
      error?: string;
      serverTicket?: Ticket;
      serverDecision?: Decision;
      serverComment?: TicketComment;
    }
  | {
      type: 'presence';
      onlineUserIds: string[];
      members?: TeamMember[];
      myRole?: Role;
    }
  | {
      type: 'kicked';
      reason: string;
    }
  | {
      type: 'pong';
    };
