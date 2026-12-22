import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type WebSocket from 'ws';
import { generateKeyBetween, sortByPosition } from '../shared/fractional.ts';
import type {
  Column,
  CsvImportMode,
  CsvImportResult,
  CsvImportTicketInput,
  Decision,
  MutationAction,
  Priority,
  ProjectSnapshot,
  Role,
  ServerWsMessage,
  SyncEvent,
  Ticket,
  TicketComment,
} from '../shared/types.ts';
import { d1Store } from './d1Store.ts';

const PROJECTS_DIR = path.resolve(process.cwd(), 'data', 'projects');
const MAX_REPLAY_EVENTS = 200;

interface ConnectedClient {
  ws: WebSocket;
  userId: string;
  userName: string;
  role: Role;
}

/**
 * One real SQLite database + WebSocket room per project,
 * mirroring a Cloudflare Durable Object with SQLite storage and Hibernation API.
 */
export class ProjectRoom {
  readonly projectId: string;
  readonly keyPrefix: string;
  private dbPath: string;
  private db: DatabaseSync;
  private clients = new Set<ConnectedClient>();

  constructor(projectId: string, keyPrefix: string, seedOwner?: { id: string; name: string }) {
    this.projectId = projectId;
    this.keyPrefix = keyPrefix;
    if (!fs.existsSync(PROJECTS_DIR)) {
      fs.mkdirSync(PROJECTS_DIR, { recursive: true });
    }
    const safeId = projectId.replace(/[^a-zA-Z0-9_-]/g, '');
    this.dbPath = path.join(PROJECTS_DIR, `${safeId}.sqlite`);
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.initSchema(seedOwner);
  }

  private initSchema(seedOwner?: { id: string; name: string }) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS columns (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        position TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS tickets (
        id TEXT PRIMARY KEY,
        ticket_key TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        description_version INTEGER NOT NULL DEFAULT 1,
        column_id TEXT NOT NULL,
        position TEXT NOT NULL,
        assignee_id TEXT,
        priority TEXT NOT NULL DEFAULT 'medium',
        labels_json TEXT NOT NULL DEFAULT '[]',
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS comments (
        id TEXT PRIMARY KEY,
        ticket_id TEXT NOT NULL,
        author_id TEXT NOT NULL,
        author_name TEXT NOT NULL,
        body TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (ticket_id) REFERENCES tickets(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS decisions (
        id TEXT PRIMARY KEY,
        decision_key TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        decision_text TEXT NOT NULL,
        rationale TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'replaced')),
        author_id TEXT NOT NULL,
        author_name TEXT NOT NULL,
        created_at TEXT NOT NULL,
        replaces_id TEXT,
        replaced_by_id TEXT
      );

      CREATE TABLE IF NOT EXISTS decision_tickets (
        decision_id TEXT NOT NULL,
        ticket_id TEXT NOT NULL,
        PRIMARY KEY (decision_id, ticket_id),
        FOREIGN KEY (decision_id) REFERENCES decisions(id) ON DELETE CASCADE,
        FOREIGN KEY (ticket_id) REFERENCES tickets(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        mutation_id TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        actor_name TEXT NOT NULL,
        action_type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS processed_mutations (
        mutation_id TEXT PRIMARY KEY,
        seq INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );
    `);

    const initMeta = (key: string, value: string) => {
      this.db.prepare('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)').run(key, value);
    };
    initMeta('ticket_counter', '0');
    initMeta('decision_counter', '0');
    initMeta('key_prefix', this.keyPrefix);

    const colCount = Number(
      this.db.prepare('SELECT COUNT(*) AS cnt FROM columns').get()?.['cnt'] ?? 0,
    );
    if (colCount === 0) {
      const now = new Date().toISOString();
      const k1 = generateKeyBetween(null, null);
      const k2 = generateKeyBetween(k1, null);
      const k3 = generateKeyBetween(k2, null);
      const insertCol = this.db.prepare(
        'INSERT INTO columns (id, title, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      );
      insertCol.run('col_todo', 'To do', k1, now, now);
      insertCol.run('col_doing', 'Doing', k2, now, now);
      insertCol.run('col_done', 'Done', k3, now, now);

      if (seedOwner) {
        this.seedInitialWorkspaceData(seedOwner, now);
      }
    }
  }

  private seedInitialWorkspaceData(owner: { id: string; name: string }, now: string) {
    const tk1 = this.nextTicketKey();
    const tk2 = this.nextTicketKey();
    const tk3 = this.nextTicketKey();

    const p1 = generateKeyBetween(null, null);
    const p2 = generateKeyBetween(p1, null);

    const insertTicket = this.db.prepare(
      `INSERT INTO tickets (id, ticket_key, title, description, description_version, column_id, position, assignee_id, priority, labels_json, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    insertTicket.run(
      'tkt_seed_1',
      tk1,
      'Set up GitHub OAuth credentials',
      'Register both preview and production /auth/callback URLs in GitHub Developer Settings and add the client credentials to Settings > Secrets.',
      'col_todo',
      p1,
      owner.id,
      'high',
      JSON.stringify(['auth', 'setup']),
      owner.id,
      now,
      now,
    );

    insertTicket.run(
      'tkt_seed_2',
      tk2,
      'Invite teammates and assign board roles',
      'Open Team settings to invite collaborators as Owner, Member, or Viewer (read-only). Removed members are disconnected immediately.',
      'col_doing',
      p1,
      owner.id,
      'medium',
      JSON.stringify(['teams']),
      owner.id,
      now,
      now,
    );

    insertTicket.run(
      'tkt_seed_3',
      tk3,
      'Verify real-time sync across two windows',
      'Open this project in a second tab or browser window, drag a ticket between columns, and test disconnect and reconnect replay.',
      'col_done',
      p2,
      owner.id,
      'low',
      JSON.stringify(['sync']),
      owner.id,
      now,
      now,
    );

    const decKey = this.nextDecisionKey();
    this.db
      .prepare(
        `INSERT INTO decisions (id, decision_key, title, decision_text, rationale, status, author_id, author_name, created_at, replaces_id, replaced_by_id)
         VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, NULL, NULL)`,
      )
      .run(
        'dec_seed_1',
        decKey,
        'Use fractional keys for board ordering',
        'Store lexicographic fractional position strings on columns and tickets instead of integer indexes.',
        'Prevents renumbering sibling rows during concurrent drags and keeps conflict merges clean across offline reconnects.',
        owner.id,
        owner.name,
        now,
      );

    this.db
      .prepare('INSERT OR IGNORE INTO decision_tickets (decision_id, ticket_id) VALUES (?, ?)')
      .run('dec_seed_1', 'tkt_seed_3');
  }

  private getMetaInt(key: string): number {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key);
    return row ? Number(row['value']) : 0;
  }

  private setMeta(key: string, value: string): void {
    this.db
      .prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value);
  }

  private nextTicketKey(): string {
    const next = this.getMetaInt('ticket_counter') + 1;
    this.setMeta('ticket_counter', String(next));
    const prefixRow = this.db.prepare("SELECT value FROM meta WHERE key = 'key_prefix'").get();
    const prefix = prefixRow ? String(prefixRow['value']) : this.keyPrefix;
    return `${prefix}-${next}`;
  }

  private nextDecisionKey(): string {
    const next = this.getMetaInt('decision_counter') + 1;
    this.setMeta('decision_counter', String(next));
    return `DEC-${next}`;
  }

  getCurrentSeq(): number {
    const row = this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS max_seq FROM events').get();
    return Number(row?.['max_seq'] ?? 0);
  }

  private getMinSeq(): number {
    const row = this.db.prepare('SELECT COALESCE(MIN(seq), 0) AS min_seq FROM events').get();
    return Number(row?.['min_seq'] ?? 0);
  }

  private mapColumn(r: Record<string, unknown>): Column {
    return {
      id: String(r['id']),
      title: String(r['title']),
      position: String(r['position']),
      createdAt: String(r['created_at']),
      updatedAt: String(r['updated_at']),
    };
  }

  private mapTicket(r: Record<string, unknown>): Ticket {
    let labels: string[] = [];
    try {
      const parsed = JSON.parse(String(r['labels_json'] || '[]'));
      if (Array.isArray(parsed)) labels = parsed.map(String);
    } catch {
      labels = [];
    }
    return {
      id: String(r['id']),
      key: String(r['ticket_key']),
      title: String(r['title']),
      description: String(r['description']),
      descriptionVersion: Number(r['description_version']),
      columnId: String(r['column_id']),
      position: String(r['position']),
      assigneeId: r['assignee_id'] ? String(r['assignee_id']) : null,
      priority: String(r['priority']) as Priority,
      labels,
      createdBy: String(r['created_by']),
      createdAt: String(r['created_at']),
      updatedAt: String(r['updated_at']),
    };
  }

  private mapComment(r: Record<string, unknown>): TicketComment {
    return {
      id: String(r['id']),
      ticketId: String(r['ticket_id']),
      authorId: String(r['author_id']),
      authorName: String(r['author_name']),
      body: String(r['body']),
      createdAt: String(r['created_at']),
    };
  }

  private getDecisionById(id: string): Decision | null {
    const r = this.db.prepare('SELECT * FROM decisions WHERE id = ? LIMIT 1').get(id);
    if (!r) return null;
    const links = this.db
      .prepare('SELECT ticket_id FROM decision_tickets WHERE decision_id = ?')
      .all(id)
      .map((l) => String(l['ticket_id']));

    return {
      id: String(r['id']),
      key: String(r['decision_key']),
      title: String(r['title']),
      decisionText: String(r['decision_text']),
      rationale: String(r['rationale']),
      status: String(r['status']) === 'replaced' ? 'replaced' : 'active',
      authorId: String(r['author_id']),
      authorName: String(r['author_name']),
      createdAt: String(r['created_at']),
      replacesId: r['replaces_id'] ? String(r['replaces_id']) : null,
      replacedById: r['replaced_by_id'] ? String(r['replaced_by_id']) : null,
      linkedTicketIds: links,
    };
  }

  private getTicketById(id: string): Ticket | null {
    const r = this.db.prepare('SELECT * FROM tickets WHERE id = ? LIMIT 1').get(id);
    return r ? this.mapTicket(r) : null;
  }

  getSnapshot(userId: string): ProjectSnapshot {
    const project = d1Store.getProject(this.projectId);
    const roleInfo = d1Store.getUserRoleInProject(userId, this.projectId);
    const members = project ? d1Store.listTeamMembers(project.teamId) : [];

    const columns = sortByPosition(
      this.db.prepare('SELECT * FROM columns').all().map((r) => this.mapColumn(r)),
    );
    const tickets = sortByPosition(
      this.db.prepare('SELECT * FROM tickets').all().map((r) => this.mapTicket(r)),
    );
    const comments = this.db
      .prepare('SELECT * FROM comments ORDER BY created_at ASC')
      .all()
      .map((r) => this.mapComment(r));

    const linkRows = this.db.prepare('SELECT decision_id, ticket_id FROM decision_tickets').all();
    const linksByDecision = new Map<string, string[]>();
    for (const lr of linkRows) {
      const did = String(lr['decision_id']);
      const tid = String(lr['ticket_id']);
      const arr = linksByDecision.get(did) || [];
      arr.push(tid);
      linksByDecision.set(did, arr);
    }

    const decisions: Decision[] = this.db
      .prepare('SELECT * FROM decisions ORDER BY created_at DESC')
      .all()
      .map((r) => ({
        id: String(r['id']),
        key: String(r['decision_key']),
        title: String(r['title']),
        decisionText: String(r['decision_text']),
        rationale: String(r['rationale']),
        status: String(r['status']) === 'replaced' ? 'replaced' : 'active',
        authorId: String(r['author_id']),
        authorName: String(r['author_name']),
        createdAt: String(r['created_at']),
        replacesId: r['replaces_id'] ? String(r['replaces_id']) : null,
        replacedById: r['replaced_by_id'] ? String(r['replaced_by_id']) : null,
        linkedTicketIds: linksByDecision.get(String(r['id'])) || [],
      }));

    return {
      projectId: this.projectId,
      seq: this.getCurrentSeq(),
      columns,
      tickets,
      comments,
      decisions,
      members,
      myRole: roleInfo?.role || 'viewer',
      onlineUserIds: this.getOnlineUserIds(),
    };
  }

  getOnlineUserIds(): string[] {
    return Array.from(new Set(Array.from(this.clients).map((c) => c.userId)));
  }

  private sendJson(ws: WebSocket, msg: ServerWsMessage) {
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }

  private broadcast(msg: ServerWsMessage) {
    const raw = JSON.stringify(msg);
    for (const client of this.clients) {
      if (client.ws.readyState === client.ws.OPEN) {
        client.ws.send(raw);
      }
    }
  }

  private broadcastPresence(includeMembers = false) {
    const onlineUserIds = this.getOnlineUserIds();
    const project = includeMembers ? d1Store.getProject(this.projectId) : null;
    const members = project ? d1Store.listTeamMembers(project.teamId) : undefined;
    for (const client of this.clients) {
      if (client.ws.readyState === client.ws.OPEN) {
        const msg: ServerWsMessage = {
          type: 'presence',
          onlineUserIds,
          ...(members ? { members } : {}),
          myRole: client.role,
        };
        client.ws.send(JSON.stringify(msg));
      }
    }
  }

  addClient(ws: WebSocket, user: { id: string; name: string }, role: Role, lastSeq = 0) {
    const client: ConnectedClient = { ws, userId: user.id, userName: user.name, role };
    this.clients.add(client);

    this.sendSyncState(client, lastSeq);
    this.broadcastPresence();

    return client;
  }

  removeClient(client: ConnectedClient) {
    this.clients.delete(client);
    this.broadcastPresence();
  }

  disconnectUser(userId: string, reason: string) {
    for (const client of Array.from(this.clients)) {
      if (client.userId === userId) {
        this.sendJson(client.ws, { type: 'kicked', reason });
        this.clients.delete(client);
        try {
          client.ws.close(4003, reason);
        } catch {
          // ignore close errors
        }
      }
    }
    this.broadcastPresence(true);
  }

  refreshTeamMembers(teamId: string) {
    const members = d1Store.listTeamMembers(teamId);
    const byUserId = new Map(members.map((m) => [m.userId, m.role]));
    for (const client of Array.from(this.clients)) {
      const updatedRole = byUserId.get(client.userId);
      if (!updatedRole) {
        this.sendJson(client.ws, { type: 'kicked', reason: 'Removed from team' });
        this.clients.delete(client);
        try {
          client.ws.close(4003, 'Removed from team');
        } catch {
          // ignore
        }
      } else {
        client.role = updatedRole;
      }
    }
    this.broadcastPresence(true);
  }

  sendSyncState(client: ConnectedClient, lastSeq: number) {
    const currentSeq = this.getCurrentSeq();
    const minSeq = this.getMinSeq();

    if (
      Number.isFinite(lastSeq) &&
      lastSeq > 0 &&
      lastSeq <= currentSeq &&
      currentSeq - lastSeq <= MAX_REPLAY_EVENTS &&
      (minSeq === 0 || lastSeq >= minSeq - 1)
    ) {
      const rows = this.db
        .prepare('SELECT * FROM events WHERE seq > ? ORDER BY seq ASC')
        .all(lastSeq);
      const events: SyncEvent[] = rows.map((r) => ({
        seq: Number(r['seq']),
        mutationId: String(r['mutation_id']),
        actorId: String(r['actor_id']),
        actorName: String(r['actor_name']),
        actionType: String(r['action_type']),
        payload: JSON.parse(String(r['payload_json'])),
        createdAt: String(r['created_at']),
      }));
      this.sendJson(client.ws, { type: 'events_replay', events, currentSeq });
      return;
    }

    this.sendJson(client.ws, { type: 'snapshot', snapshot: this.getSnapshot(client.userId) });
  }

  private recordEvent(
    mutationId: string,
    actor: { id: string; name: string },
    actionType: string,
    payload: unknown,
    now: string,
  ): SyncEvent {
    const res = this.db
      .prepare(
        'INSERT INTO events (mutation_id, actor_id, actor_name, action_type, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(mutationId, actor.id, actor.name, actionType, JSON.stringify(payload), now);

    const seq = Number(res.lastInsertRowid);
    this.db
      .prepare('INSERT INTO processed_mutations (mutation_id, seq, created_at) VALUES (?, ?, ?)')
      .run(mutationId, seq, now);

    return {
      seq,
      mutationId,
      actorId: actor.id,
      actorName: actor.name,
      actionType,
      payload,
      createdAt: now,
    };
  }

  handleMutation(client: ConnectedClient, mutationId: string, action: MutationAction) {
    if (!mutationId || typeof mutationId !== 'string' || mutationId.length > 128) {
      this.sendJson(client.ws, {
        type: 'mutation_ack',
        mutationId: String(mutationId || ''),
        ok: false,
        code: 'INVALID',
        error: 'Invalid mutationId.',
      });
      return;
    }

    // Re-check live role against D1 on every single mutation
    const membership = d1Store.getUserRoleInProject(client.userId, this.projectId);
    if (!membership) {
      this.disconnectUser(client.userId, 'No longer a member of this team');
      return;
    }
    client.role = membership.role;

    if (membership.role === 'viewer') {
      this.sendJson(client.ws, {
        type: 'mutation_ack',
        mutationId,
        ok: false,
        code: 'FORBIDDEN',
        error: 'Viewers have read-only access and cannot make changes.',
      });
      return;
    }

    // Deduplicate mutationId
    const seen = this.db
      .prepare('SELECT seq FROM processed_mutations WHERE mutation_id = ? LIMIT 1')
      .get(mutationId);
    if (seen) {
      this.sendJson(client.ws, {
        type: 'mutation_ack',
        mutationId,
        ok: true,
        duplicate: true,
        seq: Number(seen['seq']),
      });
      return;
    }

    const now = new Date().toISOString();
    const actor = { id: client.userId, name: client.userName };

    try {
      this.db.exec('BEGIN IMMEDIATE;');
      let event: SyncEvent | null = null;
      let ackExtras: Partial<Extract<ServerWsMessage, { type: 'mutation_ack' }>> = {};

      switch (action.type) {
        case 'column.create': {
          const title = action.payload.title.trim().slice(0, 60);
          if (!title) throw { code: 'INVALID', message: 'Column title is required.' };
          this.db
            .prepare(
              'INSERT INTO columns (id, title, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
            )
            .run(action.payload.id, title, action.payload.position, now, now);
          event = this.recordEvent(
            mutationId,
            actor,
            'column.created',
            { id: action.payload.id, title, position: action.payload.position, createdAt: now, updatedAt: now },
            now,
          );
          break;
        }

        case 'column.rename': {
          const title = action.payload.title.trim().slice(0, 60);
          if (!title) throw { code: 'INVALID', message: 'Column title is required.' };
          const col = this.db.prepare('SELECT id FROM columns WHERE id = ?').get(action.payload.id);
          if (!col) throw { code: 'NOT_FOUND', message: 'Column not found.' };
          this.db
            .prepare('UPDATE columns SET title = ?, updated_at = ? WHERE id = ?')
            .run(title, now, action.payload.id);
          event = this.recordEvent(
            mutationId,
            actor,
            'column.updated',
            { id: action.payload.id, title, updatedAt: now },
            now,
          );
          break;
        }

        case 'column.reorder': {
          const col = this.db.prepare('SELECT id FROM columns WHERE id = ?').get(action.payload.id);
          if (!col) throw { code: 'NOT_FOUND', message: 'Column not found.' };
          this.db
            .prepare('UPDATE columns SET position = ?, updated_at = ? WHERE id = ?')
            .run(action.payload.position, now, action.payload.id);
          event = this.recordEvent(
            mutationId,
            actor,
            'column.updated',
            { id: action.payload.id, position: action.payload.position, updatedAt: now },
            now,
          );
          break;
        }

        case 'column.delete': {
          const count = Number(
            this.db.prepare('SELECT COUNT(*) AS cnt FROM columns').get()?.['cnt'] ?? 0,
          );
          if (count <= 1) throw { code: 'INVALID', message: 'At least one column must remain.' };
          const col = this.db.prepare('SELECT id FROM columns WHERE id = ?').get(action.payload.id);
          if (!col) throw { code: 'NOT_FOUND', message: 'Column not found.' };

          const fallback = action.payload.moveTicketsToColumnId
            ? this.db
                .prepare('SELECT id FROM columns WHERE id = ? AND id != ?')
                .get(action.payload.moveTicketsToColumnId, action.payload.id)
            : this.db
                .prepare('SELECT id FROM columns WHERE id != ? ORDER BY position ASC LIMIT 1')
                .get(action.payload.id);
          if (!fallback) throw { code: 'INVALID', message: 'No target column for remaining tickets.' };
          const targetColId = String(fallback['id']);

          this.db
            .prepare('UPDATE tickets SET column_id = ?, updated_at = ? WHERE column_id = ?')
            .run(targetColId, now, action.payload.id);
          this.db.prepare('DELETE FROM columns WHERE id = ?').run(action.payload.id);

          event = this.recordEvent(
            mutationId,
            actor,
            'column.deleted',
            { id: action.payload.id, moveTicketsToColumnId: targetColId, updatedAt: now },
            now,
          );
          break;
        }

        case 'ticket.create': {
          const title = action.payload.title.trim().slice(0, 160);
          if (!title) throw { code: 'INVALID', message: 'Ticket title is required.' };
          const col = this.db.prepare('SELECT id FROM columns WHERE id = ?').get(action.payload.columnId);
          if (!col) throw { code: 'NOT_FOUND', message: 'Column not found.' };

          const key = this.nextTicketKey();
          const priority: Priority = ['low', 'medium', 'high', 'urgent'].includes(action.payload.priority)
            ? action.payload.priority
            : 'medium';
          const labels = Array.isArray(action.payload.labels)
            ? action.payload.labels.map((l) => l.trim()).filter(Boolean).slice(0, 10)
            : [];

          this.db
            .prepare(
              `INSERT INTO tickets (id, ticket_key, title, description, description_version, column_id, position, assignee_id, priority, labels_json, created_by, created_at, updated_at)
               VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              action.payload.id,
              key,
              title,
              action.payload.description || '',
              action.payload.columnId,
              action.payload.position,
              action.payload.assigneeId || null,
              priority,
              JSON.stringify(labels),
              actor.id,
              now,
              now,
            );

          const ticket = this.getTicketById(action.payload.id)!;
          ackExtras = { serverTicket: ticket };
          event = this.recordEvent(mutationId, actor, 'ticket.created', { ticket }, now);
          break;
        }

        case 'ticket.update': {
          const existing = this.getTicketById(action.payload.id);
          if (!existing) throw { code: 'NOT_FOUND', message: 'Ticket not found.' };

          // Outdated description edit check — preserve user text on client by returning server snapshot!
          if (action.payload.descriptionUpdate) {
            const { text, baseVersion } = action.payload.descriptionUpdate;
            if (baseVersion !== existing.descriptionVersion) {
              this.db.exec('ROLLBACK;');
              this.sendJson(client.ws, {
                type: 'mutation_ack',
                mutationId,
                ok: false,
                code: 'CONFLICT_DESCRIPTION',
                error:
                  'Description was updated by another teammate while you were editing. Your draft is preserved below so you can review and retry.',
                serverTicket: existing,
              });
              return;
            }
            this.db
              .prepare(
                'UPDATE tickets SET description = ?, description_version = description_version + 1, updated_at = ? WHERE id = ?',
              )
              .run(text, now, existing.id);
          }

          // Per-field Last Write Wins for all other fields
          const f = action.payload.fields || {};
          if (f.title !== undefined) {
            const t = f.title.trim().slice(0, 160);
            if (!t) throw { code: 'INVALID', message: 'Ticket title cannot be empty.' };
            this.db.prepare('UPDATE tickets SET title = ?, updated_at = ? WHERE id = ?').run(t, now, existing.id);
          }
          if (f.columnId !== undefined) {
            const col = this.db.prepare('SELECT id FROM columns WHERE id = ?').get(f.columnId);
            if (!col) throw { code: 'NOT_FOUND', message: 'Target column not found.' };
            this.db
              .prepare('UPDATE tickets SET column_id = ?, updated_at = ? WHERE id = ?')
              .run(f.columnId, now, existing.id);
          }
          if (f.position !== undefined) {
            this.db
              .prepare('UPDATE tickets SET position = ?, updated_at = ? WHERE id = ?')
              .run(f.position, now, existing.id);
          }
          if (f.assigneeId !== undefined) {
            this.db
              .prepare('UPDATE tickets SET assignee_id = ?, updated_at = ? WHERE id = ?')
              .run(f.assigneeId || null, now, existing.id);
          }
          if (f.priority !== undefined && ['low', 'medium', 'high', 'urgent'].includes(f.priority)) {
            this.db
              .prepare('UPDATE tickets SET priority = ?, updated_at = ? WHERE id = ?')
              .run(f.priority, now, existing.id);
          }
          if (f.labels !== undefined) {
            const cleaned = Array.isArray(f.labels)
              ? f.labels.map((l) => l.trim()).filter(Boolean).slice(0, 10)
              : [];
            this.db
              .prepare('UPDATE tickets SET labels_json = ?, updated_at = ? WHERE id = ?')
              .run(JSON.stringify(cleaned), now, existing.id);
          }

          const updated = this.getTicketById(existing.id)!;
          ackExtras = { serverTicket: updated };
          event = this.recordEvent(
            mutationId,
            actor,
            'ticket.updated',
            {
              id: updated.id,
              fields: f,
              ...(action.payload.descriptionUpdate
                ? {
                    description: updated.description,
                    descriptionVersion: updated.descriptionVersion,
                  }
                : {}),
              updatedAt: now,
            },
            now,
          );
          break;
        }

        case 'ticket.delete': {
          const existing = this.getTicketById(action.payload.id);
          if (!existing) throw { code: 'NOT_FOUND', message: 'Ticket not found.' };
          this.db.prepare('DELETE FROM tickets WHERE id = ?').run(existing.id);
          event = this.recordEvent(mutationId, actor, 'ticket.deleted', { id: existing.id }, now);
          break;
        }

        case 'comment.create': {
          const body = action.payload.body.trim().slice(0, 2000);
          if (!body) throw { code: 'INVALID', message: 'Comment cannot be empty.' };
          const ticket = this.getTicketById(action.payload.ticketId);
          if (!ticket) throw { code: 'NOT_FOUND', message: 'Ticket not found.' };

          this.db
            .prepare(
              'INSERT INTO comments (id, ticket_id, author_id, author_name, body, created_at) VALUES (?, ?, ?, ?, ?, ?)',
            )
            .run(action.payload.id, ticket.id, actor.id, actor.name, body, now);

          const comment: TicketComment = {
            id: action.payload.id,
            ticketId: ticket.id,
            authorId: actor.id,
            authorName: actor.name,
            body,
            createdAt: now,
          };
          ackExtras = { serverComment: comment };
          event = this.recordEvent(mutationId, actor, 'comment.created', { comment }, now);
          break;
        }

        case 'decision.create': {
          const title = action.payload.title.trim().slice(0, 140);
          const decisionText = action.payload.decisionText.trim().slice(0, 4000);
          const rationale = (action.payload.rationale || '').trim().slice(0, 4000);
          if (!title || !decisionText) {
            throw { code: 'INVALID', message: 'Title and what we decided are required.' };
          }
          const key = this.nextDecisionKey();
          this.db
            .prepare(
              `INSERT INTO decisions (id, decision_key, title, decision_text, rationale, status, author_id, author_name, created_at, replaces_id, replaced_by_id)
               VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, NULL, NULL)`,
            )
            .run(action.payload.id, key, title, decisionText, rationale, actor.id, actor.name, now);

          for (const ticketId of action.payload.linkedTicketIds || []) {
            if (this.getTicketById(ticketId)) {
              this.db
                .prepare('INSERT OR IGNORE INTO decision_tickets (decision_id, ticket_id) VALUES (?, ?)')
                .run(action.payload.id, ticketId);
            }
          }

          const decision = this.getDecisionById(action.payload.id)!;
          ackExtras = { serverDecision: decision };
          event = this.recordEvent(mutationId, actor, 'decision.created', { decision }, now);
          break;
        }

        case 'decision.replace': {
          const oldDec = this.getDecisionById(action.payload.oldDecisionId);
          if (!oldDec) throw { code: 'NOT_FOUND', message: 'Decision to replace not found.' };

          const n = action.payload.newDecision;
          const title = n.title.trim().slice(0, 140);
          const decisionText = n.decisionText.trim().slice(0, 4000);
          const rationale = (n.rationale || '').trim().slice(0, 4000);
          if (!title || !decisionText) {
            throw { code: 'INVALID', message: 'Title and what we decided are required.' };
          }
          const key = this.nextDecisionKey();

          this.db
            .prepare(
              `INSERT INTO decisions (id, decision_key, title, decision_text, rationale, status, author_id, author_name, created_at, replaces_id, replaced_by_id)
               VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, NULL)`,
            )
            .run(n.id, key, title, decisionText, rationale, actor.id, actor.name, now, oldDec.id);

          this.db
            .prepare("UPDATE decisions SET status = 'replaced', replaced_by_id = ? WHERE id = ?")
            .run(n.id, oldDec.id);

          for (const ticketId of n.linkedTicketIds || []) {
            if (this.getTicketById(ticketId)) {
              this.db
                .prepare('INSERT OR IGNORE INTO decision_tickets (decision_id, ticket_id) VALUES (?, ?)')
                .run(n.id, ticketId);
            }
          }

          const newDecision = this.getDecisionById(n.id)!;
          const updatedOld = this.getDecisionById(oldDec.id)!;
          ackExtras = { serverDecision: newDecision };
          event = this.recordEvent(
            mutationId,
            actor,
            'decision.replaced',
            { oldDecision: updatedOld, newDecision },
            now,
          );
          break;
        }
      }

      this.db.exec('COMMIT;');

      if (event) {
        this.sendJson(client.ws, {
          type: 'mutation_ack',
          mutationId,
          ok: true,
          seq: event.seq,
          ...ackExtras,
        });
        this.broadcast({ type: 'event', event });
      }
    } catch (err: unknown) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // ignore rollback error
      }
      const typed = err as { code?: 'INVALID' | 'NOT_FOUND' | 'FORBIDDEN'; message?: string };
      this.sendJson(client.ws, {
        type: 'mutation_ack',
        mutationId,
        ok: false,
        code: typed.code || 'INVALID',
        error: typed.message || 'Could not apply change.',
      });
    }
  }

  destroy(reason: string) {
    for (const client of Array.from(this.clients)) {
      this.sendJson(client.ws, { type: 'kicked', reason });
      this.clients.delete(client);
      try {
        client.ws.close(4003, reason);
      } catch {
        // ignore close errors
      }
    }
    try {
      this.db.close();
    } catch {
      // ignore close errors
    }
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        const target = `${this.dbPath}${suffix}`;
        if (fs.existsSync(target)) fs.unlinkSync(target);
      } catch {
        // ignore unlink errors
      }
    }
  }

  importCsv(
    actor: { id: string; name: string },
    mode: CsvImportMode,
    rawTickets: CsvImportTicketInput[],
    mutationIdRaw?: string,
  ): { result?: CsvImportResult; error?: string; status?: number } {
    if (!['append', 'overwrite_columns', 'overwrite_board'].includes(mode)) {
      return { error: 'Invalid import mode.', status: 400 };
    }
    if (!Array.isArray(rawTickets) || rawTickets.length === 0) {
      return { error: 'Provide at least one ticket row to import.', status: 400 };
    }
    if (rawTickets.length > 500) {
      return { error: 'Import is limited to 500 tickets at a time.', status: 400 };
    }

    const cleanedTickets = rawTickets
      .map((t) => ({
        title: String(t.title || '').trim().slice(0, 160),
        description: String(t.description || '').slice(0, 10000),
        columnTitle: String(t.columnTitle || 'To do').trim().slice(0, 60) || 'To do',
        priority: (['low', 'medium', 'high', 'urgent'].includes(String(t.priority))
          ? t.priority
          : 'medium') as Priority,
        labels: Array.isArray(t.labels)
          ? t.labels.map((l) => String(l).trim().slice(0, 40)).filter(Boolean).slice(0, 10)
          : [],
        assigneeId: t.assigneeId ? String(t.assigneeId) : null,
      }))
      .filter((t) => t.title.length > 0);

    if (cleanedTickets.length === 0) {
      return { error: 'No valid ticket rows with titles were found.', status: 400 };
    }

    const mutationId =
      mutationIdRaw && typeof mutationIdRaw === 'string' && mutationIdRaw.length <= 128
        ? mutationIdRaw
        : `mut_csv_${crypto.randomUUID()}`;

    const seen = this.db
      .prepare('SELECT seq FROM processed_mutations WHERE mutation_id = ? LIMIT 1')
      .get(mutationId);
    if (seen) {
      return {
        result: {
          ok: true,
          mode,
          importedCount: 0,
          createdColumnsCount: 0,
          removedTicketsCount: 0,
          snapshot: this.getSnapshot(actor.id),
        },
      };
    }

    const now = new Date().toISOString();
    let createdColumnsCount = 0;
    let removedTicketsCount = 0;
    let event: SyncEvent | null = null;

    try {
      this.db.exec('BEGIN IMMEDIATE;');

      const colByLowerTitle = new Map<string, Column>();
      const lastTicketPosByCol = new Map<string, string | null>();
      let lastColPos: string | null = null;

      if (mode === 'overwrite_board') {
        const countRow = this.db.prepare('SELECT COUNT(*) AS cnt FROM tickets').get();
        removedTicketsCount = Number(countRow?.['cnt'] ?? 0);
        this.db.prepare('DELETE FROM tickets').run();
        this.db.prepare('DELETE FROM columns').run();
      } else {
        const existingCols = sortByPosition(
          this.db.prepare('SELECT * FROM columns').all().map((r) => this.mapColumn(r)),
        );
        for (const c of existingCols) {
          colByLowerTitle.set(c.title.trim().toLowerCase(), c);
          lastColPos = c.position;
        }
        const existingTickets = sortByPosition(
          this.db.prepare('SELECT * FROM tickets').all().map((r) => this.mapTicket(r)),
        );
        for (const t of existingTickets) {
          lastTicketPosByCol.set(t.columnId, t.position);
        }
      }

      // Ensure all referenced columns exist in first-seen CSV order
      const uniqueColTitles: string[] = [];
      const seenColLower = new Set<string>();
      for (const item of cleanedTickets) {
        const key = item.columnTitle.toLowerCase();
        if (!seenColLower.has(key)) {
          seenColLower.add(key);
          uniqueColTitles.push(item.columnTitle);
        }
      }

      const insertCol = this.db.prepare(
        'INSERT INTO columns (id, title, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      );
      for (const colTitle of uniqueColTitles) {
        const key = colTitle.toLowerCase();
        if (!colByLowerTitle.has(key)) {
          const id = `col_${crypto.randomUUID().slice(0, 12)}`;
          const position = generateKeyBetween(lastColPos, null);
          lastColPos = position;
          insertCol.run(id, colTitle, position, now, now);
          const col: Column = { id, title: colTitle, position, createdAt: now, updatedAt: now };
          colByLowerTitle.set(key, col);
          lastTicketPosByCol.set(id, null);
          createdColumnsCount += 1;
        }
      }

      if (mode === 'overwrite_columns') {
        for (const key of seenColLower) {
          const col = colByLowerTitle.get(key);
          if (!col) continue;
          const cntRow = this.db
            .prepare('SELECT COUNT(*) AS cnt FROM tickets WHERE column_id = ?')
            .get(col.id);
          removedTicketsCount += Number(cntRow?.['cnt'] ?? 0);
          this.db.prepare('DELETE FROM tickets WHERE column_id = ?').run(col.id);
          lastTicketPosByCol.set(col.id, null);
        }
      }

      // Validate assignee IDs against current team members
      const project = d1Store.getProject(this.projectId);
      const validMemberIds = new Set(
        project ? d1Store.listTeamMembers(project.teamId).map((m) => m.userId) : [],
      );

      const insertTicket = this.db.prepare(
        `INSERT INTO tickets (id, ticket_key, title, description, description_version, column_id, position, assignee_id, priority, labels_json, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      for (const item of cleanedTickets) {
        const col = colByLowerTitle.get(item.columnTitle.toLowerCase())!;
        const prevPos = lastTicketPosByCol.get(col.id) || null;
        const position = generateKeyBetween(prevPos, null);
        lastTicketPosByCol.set(col.id, position);

        const id = `tkt_${crypto.randomUUID().slice(0, 12)}`;
        const ticketKey = this.nextTicketKey();
        const assigneeId = item.assigneeId && validMemberIds.has(item.assigneeId) ? item.assigneeId : null;

        insertTicket.run(
          id,
          ticketKey,
          item.title,
          item.description,
          col.id,
          position,
          assigneeId,
          item.priority,
          JSON.stringify(item.labels),
          actor.id,
          now,
          now,
        );
      }

      const columns = sortByPosition(
        this.db.prepare('SELECT * FROM columns').all().map((r) => this.mapColumn(r)),
      );
      const tickets = sortByPosition(
        this.db.prepare('SELECT * FROM tickets').all().map((r) => this.mapTicket(r)),
      );

      event = this.recordEvent(
        mutationId,
        actor,
        'board.imported',
        {
          mode,
          importedCount: cleanedTickets.length,
          createdColumnsCount,
          removedTicketsCount,
          columns,
          tickets,
        },
        now,
      );

      this.db.exec('COMMIT;');

      if (event) {
        this.broadcast({ type: 'event', event });
      }

      return {
        result: {
          ok: true,
          mode,
          importedCount: cleanedTickets.length,
          createdColumnsCount,
          removedTicketsCount,
          snapshot: this.getSnapshot(actor.id),
        },
      };
    } catch (err) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // ignore rollback error
      }
      const message = err instanceof Error ? err.message : 'Could not import CSV tickets.';
      return { error: message, status: 500 };
    }
  }
}

class ProjectRoomManager {
  private rooms = new Map<string, ProjectRoom>();

  getRoom(projectId: string, seedOwner?: { id: string; name: string }): ProjectRoom | null {
    const existing = this.rooms.get(projectId);
    if (existing) return existing;

    const project = d1Store.getProject(projectId);
    if (!project) return null;

    const room = new ProjectRoom(project.id, project.keyPrefix, seedOwner);
    this.rooms.set(projectId, room);
    return room;
  }

  destroyProject(projectId: string, reason = 'Project deleted') {
    const existing = this.rooms.get(projectId);
    if (existing) {
      existing.destroy(reason);
      this.rooms.delete(projectId);
      return;
    }
    const safeId = projectId.replace(/[^a-zA-Z0-9_-]/g, '');
    const dbPath = path.join(PROJECTS_DIR, `${safeId}.sqlite`);
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        const target = `${dbPath}${suffix}`;
        if (fs.existsSync(target)) fs.unlinkSync(target);
      } catch {
        // ignore unlink errors
      }
    }
  }

  destroyProjects(projectIds: string[], reason = 'Team deleted') {
    for (const pid of projectIds) {
      this.destroyProject(pid, reason);
    }
  }

  disconnectUserFromTeam(teamId: string, userId: string, reason: string) {
    const projects = d1Store.listProjectsInTeam(teamId);
    for (const p of projects) {
      const room = this.rooms.get(p.id);
      if (room) {
        room.disconnectUser(userId, reason);
      }
    }
  }

  refreshTeam(teamId: string) {
    const projects = d1Store.listProjectsInTeam(teamId);
    for (const p of projects) {
      const room = this.rooms.get(p.id);
      if (room) {
        room.refreshTeamMembers(teamId);
      }
    }
  }
}

export const roomManager = new ProjectRoomManager();
