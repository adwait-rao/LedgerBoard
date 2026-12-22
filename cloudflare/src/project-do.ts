/**
 * Cloudflare Durable Object with SQLite storage & WebSocket Hibernation API.
 * One instance per project (`env.PROJECT_DO.idFromName(projectId)`).
 */

type Role = 'owner' | 'member' | 'viewer';

interface SocketAttachment {
  userId: string;
  userName: string;
  role: Role;
}

const MAX_REPLAY_EVENTS = 200;

export class ProjectDO {
  private ctx: DurableObjectState;
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState) {
    this.ctx = ctx;
    this.sql = ctx.storage.sql;
    this.ctx.blockConcurrencyWhile(async () => {
      this.initSchema();
    });
  }

  private initSchema() {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS columns (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, position TEXT NOT NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS tickets (
        id TEXT PRIMARY KEY, ticket_key TEXT NOT NULL UNIQUE, title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '', description_version INTEGER NOT NULL DEFAULT 1,
        column_id TEXT NOT NULL, position TEXT NOT NULL, assignee_id TEXT,
        priority TEXT NOT NULL DEFAULT 'medium', labels_json TEXT NOT NULL DEFAULT '[]',
        created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS comments (
        id TEXT PRIMARY KEY, ticket_id TEXT NOT NULL, author_id TEXT NOT NULL,
        author_name TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS decisions (
        id TEXT PRIMARY KEY, decision_key TEXT NOT NULL UNIQUE, title TEXT NOT NULL,
        decision_text TEXT NOT NULL, rationale TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active', author_id TEXT NOT NULL,
        author_name TEXT NOT NULL, created_at TEXT NOT NULL,
        replaces_id TEXT, replaced_by_id TEXT
      );
      CREATE TABLE IF NOT EXISTS decision_tickets (
        decision_id TEXT NOT NULL, ticket_id TEXT NOT NULL,
        PRIMARY KEY (decision_id, ticket_id)
      );
      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, mutation_id TEXT NOT NULL,
        actor_id TEXT NOT NULL, actor_name TEXT NOT NULL,
        action_type TEXT NOT NULL, payload_json TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS processed_mutations (
        mutation_id TEXT PRIMARY KEY, seq INTEGER NOT NULL, created_at TEXT NOT NULL
      );
    `);

    const countRow = this.sql.exec('SELECT COUNT(*) AS cnt FROM columns').one();
    if (Number(countRow.cnt) === 0) {
      const now = new Date().toISOString();
      this.sql.exec(
        'INSERT INTO columns (id, title, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?), (?, ?, ?, ?, ?), (?, ?, ?, ?, ?)',
        'col_todo', 'To do', 'V', now, now,
        'col_doing', 'Doing', 'Z', now, now,
        'col_done', 'Done', 'd', now, now,
      );
      this.sql.exec("INSERT OR IGNORE INTO meta (key, value) VALUES ('ticket_counter', '0')");
      this.sql.exec("INSERT OR IGNORE INTO meta (key, value) VALUES ('decision_counter', '0')");
      this.sql.exec("INSERT OR IGNORE INTO meta (key, value) VALUES ('key_prefix', 'APP')");
    }
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    // Internal control route called by Worker when a team member is removed
    if (url.pathname === '/internal/disconnect' && request.method === 'POST') {
      const { userId, reason } = (await request.json()) as { userId: string; reason: string };
      for (const ws of this.ctx.getWebSockets()) {
        const meta = ws.deserializeAttachment() as SocketAttachment | null;
        if (meta && meta.userId === userId) {
          ws.send(JSON.stringify({ type: 'kicked', reason }));
          ws.close(4003, reason);
        }
      }
      return Response.json({ ok: true });
    }

    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected WebSocket upgrade', { status: 426 });
    }

    const userId = request.headers.get('X-User-Id') || '';
    const userName = request.headers.get('X-User-Name') || '';
    const role = (request.headers.get('X-User-Role') || 'viewer') as Role;
    const lastSeq = Number(url.searchParams.get('lastSeq') || '0');

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    // Use WebSocket Hibernation API
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ userId, userName, role } satisfies SocketAttachment);

    this.sendSyncState(server, lastSeq, userId, role);
    this.broadcastPresence();

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    const meta = ws.deserializeAttachment() as SocketAttachment | null;
    if (!meta) return;

    let msg: { type: string; mutationId?: string; action?: any; lastSeq?: number };
    try {
      msg = JSON.parse(typeof message === 'string' ? message : new TextDecoder().decode(message));
    } catch {
      return;
    }

    if (msg.type === 'ping') {
      ws.send(JSON.stringify({ type: 'pong' }));
      return;
    }

    if (msg.type === 'sync_request') {
      this.sendSyncState(ws, Number(msg.lastSeq || 0), meta.userId, meta.role);
      return;
    }

    if (msg.type === 'mutate' && msg.mutationId && msg.action) {
      if (meta.role === 'viewer') {
        ws.send(
          JSON.stringify({
            type: 'mutation_ack',
            mutationId: msg.mutationId,
            ok: false,
            code: 'FORBIDDEN',
            error: 'Viewers have read-only access.',
          }),
        );
        return;
      }

      // Deduplicate mutationId
      const existing = this.sql
        .exec('SELECT seq FROM processed_mutations WHERE mutation_id = ?', msg.mutationId)
        .toArray();
      if (existing.length > 0) {
        ws.send(
          JSON.stringify({
            type: 'mutation_ack',
            mutationId: msg.mutationId,
            ok: true,
            duplicate: true,
            seq: Number(existing[0].seq),
          }),
        );
        return;
      }

      this.applyAndBroadcast(ws, meta, msg.mutationId, msg.action);
    }
  }

  async webSocketClose() {
    this.broadcastPresence();
  }

  async webSocketError() {
    this.broadcastPresence();
  }

  private getCurrentSeq(): number {
    const row = this.sql.exec('SELECT COALESCE(MAX(seq), 0) AS max_seq FROM events').one();
    return Number(row.max_seq);
  }

  private sendSyncState(ws: WebSocket, lastSeq: number, _userId: string, role: Role) {
    const currentSeq = this.getCurrentSeq();
    if (lastSeq > 0 && lastSeq <= currentSeq && currentSeq - lastSeq <= MAX_REPLAY_EVENTS) {
      const rows = this.sql.exec('SELECT * FROM events WHERE seq > ? ORDER BY seq ASC', lastSeq).toArray();
      const events = rows.map((r) => ({
        seq: Number(r.seq),
        mutationId: String(r.mutation_id),
        actorId: String(r.actor_id),
        actorName: String(r.actor_name),
        actionType: String(r.action_type),
        payload: JSON.parse(String(r.payload_json)),
        createdAt: String(r.created_at),
      }));
      ws.send(JSON.stringify({ type: 'events_replay', events, currentSeq }));
      return;
    }

    const columns = this.sql.exec('SELECT * FROM columns ORDER BY position ASC').toArray();
    const tickets = this.sql.exec('SELECT * FROM tickets ORDER BY position ASC').toArray();
    const comments = this.sql.exec('SELECT * FROM comments ORDER BY created_at ASC').toArray();
    const decisions = this.sql.exec('SELECT * FROM decisions ORDER BY created_at DESC').toArray();
    const links = this.sql.exec('SELECT * FROM decision_tickets').toArray();

    ws.send(
      JSON.stringify({
        type: 'snapshot',
        snapshot: { seq: currentSeq, columns, tickets, comments, decisions, links, myRole: role },
      }),
    );
  }

  private broadcastPresence() {
    const onlineUserIds = Array.from(
      new Set(
        this.ctx
          .getWebSockets()
          .map((s) => (s.deserializeAttachment() as SocketAttachment | null)?.userId)
          .filter(Boolean),
      ),
    );
    const payload = JSON.stringify({ type: 'presence', onlineUserIds });
    for (const s of this.ctx.getWebSockets()) {
      try {
        s.send(payload);
      } catch {
        // ignore closed socket
      }
    }
  }

  private applyAndBroadcast(ws: WebSocket, meta: SocketAttachment, mutationId: string, action: any) {
    const now = new Date().toISOString();
    // Apply column/ticket/comment/decision mutations transactionally via this.ctx.storage.transactionSync
    // Mirror the exact logic in /server/projectRoom.ts including descriptionVersion conflict checks:
    this.ctx.storage.transactionSync(() => {
      if (action.type === 'ticket.update' && action.payload.descriptionUpdate) {
        const cur = this.sql
          .exec('SELECT description, description_version FROM tickets WHERE id = ?', action.payload.id)
          .toArray();
        if (cur.length === 0) throw new Error('Ticket not found');
        if (Number(cur[0].description_version) !== Number(action.payload.descriptionUpdate.baseVersion)) {
          ws.send(
            JSON.stringify({
              type: 'mutation_ack',
              mutationId,
              ok: false,
              code: 'CONFLICT_DESCRIPTION',
              error: 'Description was updated by another teammate. Your draft is preserved.',
              serverDescription: String(cur[0].description),
              serverDescriptionVersion: Number(cur[0].description_version),
            }),
          );
          return;
        }
        this.sql.exec(
          'UPDATE tickets SET description = ?, description_version = description_version + 1, updated_at = ? WHERE id = ?',
          action.payload.descriptionUpdate.text,
          now,
          action.payload.id,
        );
      }

      const ev = this.sql
        .exec(
          'INSERT INTO events (mutation_id, actor_id, actor_name, action_type, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING seq',
          mutationId,
          meta.userId,
          meta.userName,
          action.type,
          JSON.stringify(action.payload),
          now,
        )
        .one();
      const seq = Number(ev.seq);
      this.sql.exec(
        'INSERT INTO processed_mutations (mutation_id, seq, created_at) VALUES (?, ?, ?)',
        mutationId,
        seq,
        now,
      );

      ws.send(JSON.stringify({ type: 'mutation_ack', mutationId, ok: true, seq }));
      const raw = JSON.stringify({
        type: 'event',
        event: { seq, mutationId, actorId: meta.userId, actorName: meta.userName, actionType: action.type, payload: action.payload, createdAt: now },
      });
      for (const s of this.ctx.getWebSockets()) {
        try {
          s.send(raw);
        } catch {
          // ignore
        }
      }
    });
  }
}
