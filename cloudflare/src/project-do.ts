import { DurableObject } from 'cloudflare:workers';
import { generateKeyBetween, sortByPosition } from '../../shared/fractional';
import type {
  ClientWsMessage,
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
  TeamMember,
  Ticket,
  TicketComment,
} from '../../shared/types';
import type { Env } from './env';

interface SocketAttachment {
  userId: string;
  userName: string;
  role: Role;
}

const MAX_REPLAY_EVENTS = 200;

export class ProjectDO extends DurableObject<Env> {
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.ctx.blockConcurrencyWhile(async () => {
      this.initSchema();
    });
  }

  private initSchema() {
    this.sql.exec(`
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

    this.sql.exec("INSERT OR IGNORE INTO meta (key, value) VALUES ('ticket_counter', '0')");
    this.sql.exec("INSERT OR IGNORE INTO meta (key, value) VALUES ('decision_counter', '0')");
    this.sql.exec("INSERT OR IGNORE INTO meta (key, value) VALUES ('key_prefix', 'APP')");
    this.sql.exec("INSERT OR IGNORE INTO meta (key, value) VALUES ('project_id', '')");

    const countRow = this.sql.exec('SELECT COUNT(*) AS cnt FROM columns').one();
    if (Number(countRow['cnt']) === 0) {
      const now = new Date().toISOString();
      const k1 = generateKeyBetween(null, null);
      const k2 = generateKeyBetween(k1, null);
      const k3 = generateKeyBetween(k2, null);
      this.sql.exec(
        'INSERT INTO columns (id, title, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?), (?, ?, ?, ?, ?), (?, ?, ?, ?, ?)',
        'col_todo', 'To do', k1, now, now,
        'col_doing', 'Doing', k2, now, now,
        'col_done', 'Done', k3, now, now,
      );
    }
  }

  private getMeta(key: string, fallback = ''): string {
    const rows = this.sql.exec('SELECT value FROM meta WHERE key = ? LIMIT 1', key).toArray();
    return rows.length > 0 ? String(rows[0]['value']) : fallback;
  }

  private setMeta(key: string, value: string) {
    this.sql.exec(
      'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      key,
      value,
    );
  }

  private nextTicketKey(): string {
    const next = Number(this.getMeta('ticket_counter', '0')) + 1;
    this.setMeta('ticket_counter', String(next));
    const prefix = this.getMeta('key_prefix', 'APP') || 'APP';
    return `${prefix}-${next}`;
  }

  private nextDecisionKey(): string {
    const next = Number(this.getMeta('decision_counter', '0')) + 1;
    this.setMeta('decision_counter', String(next));
    return `DEC-${next}`;
  }

  private getCurrentSeq(): number {
    const row = this.sql.exec('SELECT COALESCE(MAX(seq), 0) AS max_seq FROM events').one();
    return Number(row['max_seq']);
  }

  private getMinSeq(): number {
    const row = this.sql.exec('SELECT COALESCE(MIN(seq), 0) AS min_seq FROM events').one();
    return Number(row['min_seq']);
  }

  private mapColumn(r: Record<string, SqlStorageValue>): Column {
    return {
      id: String(r['id']),
      title: String(r['title']),
      position: String(r['position']),
      createdAt: String(r['created_at']),
      updatedAt: String(r['updated_at']),
    };
  }

  private mapTicket(r: Record<string, SqlStorageValue>): Ticket {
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

  private getTicketById(id: string): Ticket | null {
    const rows = this.sql.exec('SELECT * FROM tickets WHERE id = ? LIMIT 1', id).toArray();
    return rows.length > 0 ? this.mapTicket(rows[0]) : null;
  }

  private getDecisionById(id: string): Decision | null {
    const rows = this.sql.exec('SELECT * FROM decisions WHERE id = ? LIMIT 1', id).toArray();
    if (rows.length === 0) return null;
    const r = rows[0];
    const links = this.sql
      .exec('SELECT ticket_id FROM decision_tickets WHERE decision_id = ?', id)
      .toArray()
      .map((lr) => String(lr['ticket_id']));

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

  private async fetchMembersAndRole(
    projectId: string,
    userId?: string,
  ): Promise<{ members: TeamMember[]; role: Role | null }> {
    if (!projectId) return { members: [], role: null };
    const project = await this.env.DB.prepare('SELECT team_id FROM projects WHERE id = ? LIMIT 1')
      .bind(projectId)
      .first<{ team_id: string }>();
    if (!project) return { members: [], role: null };

    const memberRows = await this.env.DB.prepare(
      `SELECT u.id AS user_id, u.name, u.email, u.avatar_url, tm.role, tm.joined_at
       FROM team_members tm
       JOIN users u ON u.id = tm.user_id
       WHERE tm.team_id = ?
       ORDER BY CASE tm.role WHEN 'owner' THEN 0 WHEN 'member' THEN 1 ELSE 2 END, tm.joined_at ASC`,
    )
      .bind(project.team_id)
      .all<{
        user_id: string;
        name: string;
        email: string;
        avatar_url: string | null;
        role: Role;
        joined_at: string;
      }>();

    const members: TeamMember[] = memberRows.results.map((r) => ({
      userId: r.user_id,
      name: r.name,
      email: r.email,
      avatarUrl: r.avatar_url,
      role: r.role,
      joinedAt: r.joined_at,
    }));

    const found = userId ? members.find((m) => m.userId === userId)?.role || null : null;
    return { members, role: found };
  }

  private async buildSnapshot(projectId: string, userId: string, fallbackRole: Role): Promise<ProjectSnapshot> {
    const { members, role } = await this.fetchMembersAndRole(projectId, userId);

    const columns = sortByPosition(
      this.sql.exec('SELECT * FROM columns').toArray().map((r) => this.mapColumn(r)),
    );
    const tickets = sortByPosition(
      this.sql.exec('SELECT * FROM tickets').toArray().map((r) => this.mapTicket(r)),
    );
    const comments: TicketComment[] = this.sql
      .exec('SELECT * FROM comments ORDER BY created_at ASC')
      .toArray()
      .map((r) => ({
        id: String(r['id']),
        ticketId: String(r['ticket_id']),
        authorId: String(r['author_id']),
        authorName: String(r['author_name']),
        body: String(r['body']),
        createdAt: String(r['created_at']),
      }));

    const linkRows = this.sql.exec('SELECT decision_id, ticket_id FROM decision_tickets').toArray();
    const linksByDecision = new Map<string, string[]>();
    for (const lr of linkRows) {
      const did = String(lr['decision_id']);
      const list = linksByDecision.get(did) || [];
      list.push(String(lr['ticket_id']));
      linksByDecision.set(did, list);
    }

    const decisions: Decision[] = this.sql
      .exec('SELECT * FROM decisions ORDER BY created_at DESC')
      .toArray()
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
      projectId: projectId || this.getMeta('project_id'),
      seq: this.getCurrentSeq(),
      columns,
      tickets,
      comments,
      decisions,
      members,
      myRole: role || fallbackRole,
      onlineUserIds: this.getOnlineUserIds(),
    };
  }

  private getOnlineUserIds(): string[] {
    const ids = new Set<string>();
    for (const ws of this.ctx.getWebSockets()) {
      const meta = ws.deserializeAttachment() as SocketAttachment | null;
      if (meta?.userId) ids.add(meta.userId);
    }
    return Array.from(ids);
  }

  private sendJson(ws: WebSocket, msg: ServerWsMessage) {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      // socket already closing
    }
  }

  private broadcast(msg: ServerWsMessage) {
    const raw = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(raw);
      } catch {
        // ignore closed sockets
      }
    }
  }

  private broadcastPresence(members?: TeamMember[]) {
    const onlineUserIds = this.getOnlineUserIds();
    for (const ws of this.ctx.getWebSockets()) {
      const meta = ws.deserializeAttachment() as SocketAttachment | null;
      this.sendJson(ws, {
        type: 'presence',
        onlineUserIds,
        ...(members ? { members } : {}),
        ...(meta ? { myRole: meta.role } : {}),
      });
    }
  }

  private async sendSyncState(ws: WebSocket, projectId: string, lastSeq: number, userId: string, role: Role) {
    const currentSeq = this.getCurrentSeq();
    const minSeq = this.getMinSeq();

    if (
      Number.isFinite(lastSeq) &&
      lastSeq > 0 &&
      lastSeq <= currentSeq &&
      currentSeq - lastSeq <= MAX_REPLAY_EVENTS &&
      (minSeq === 0 || lastSeq >= minSeq - 1)
    ) {
      const rows = this.sql.exec('SELECT * FROM events WHERE seq > ? ORDER BY seq ASC', lastSeq).toArray();
      const events: SyncEvent[] = rows.map((r) => ({
        seq: Number(r['seq']),
        mutationId: String(r['mutation_id']),
        actorId: String(r['actor_id']),
        actorName: String(r['actor_name']),
        actionType: String(r['action_type']),
        payload: JSON.parse(String(r['payload_json'])),
        createdAt: String(r['created_at']),
      }));
      this.sendJson(ws, { type: 'events_replay', events, currentSeq });
      return;
    }

    const snapshot = await this.buildSnapshot(projectId, userId, role);
    this.sendJson(ws, { type: 'snapshot', snapshot });
  }

  private seedProject(projectId: string, keyPrefix: string, owner?: { id: string; name: string }) {
    this.setMeta('project_id', projectId);
    this.setMeta('key_prefix', keyPrefix);

    if (!owner) return;
    const ticketCount = Number(this.sql.exec('SELECT COUNT(*) AS cnt FROM tickets').one()['cnt']);
    if (ticketCount > 0) return;

    const now = new Date().toISOString();
    const tk1 = this.nextTicketKey();
    const tk2 = this.nextTicketKey();
    const tk3 = this.nextTicketKey();
    const p1 = generateKeyBetween(null, null);
    const p2 = generateKeyBetween(p1, null);

    this.sql.exec(
      `INSERT INTO tickets (id, ticket_key, title, description, description_version, column_id, position, assignee_id, priority, labels_json, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?),
              (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?),
              (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`,
      'tkt_seed_1', tk1, 'Set up GitHub OAuth credentials',
      'Register your workers.dev /auth/callback URL in GitHub Developer Settings and add GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET via wrangler secret put.',
      'col_todo', p1, owner.id, 'high', JSON.stringify(['auth', 'setup']), owner.id, now, now,
      'tkt_seed_2', tk2, 'Invite teammates and assign board roles',
      'Open Teams to invite collaborators as Owner, Member, or Viewer (read-only). Removed members are disconnected immediately.',
      'col_doing', p1, owner.id, 'medium', JSON.stringify(['teams']), owner.id, now, now,
      'tkt_seed_3', tk3, 'Verify real-time sync across two windows',
      'Open this project in a second tab or browser window, drag a ticket between columns, and test disconnect and reconnect replay.',
      'col_done', p2, owner.id, 'low', JSON.stringify(['sync']), owner.id, now, now,
    );

    const decKey = this.nextDecisionKey();
    this.sql.exec(
      `INSERT INTO decisions (id, decision_key, title, decision_text, rationale, status, author_id, author_name, created_at, replaces_id, replaced_by_id)
       VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, NULL, NULL)`,
      'dec_seed_1', decKey,
      'Use fractional keys for board ordering',
      'Store lexicographic fractional position strings on columns and tickets instead of integer indexes.',
      'Prevents renumbering sibling rows during concurrent drags and keeps conflict merges clean across offline reconnects.',
      owner.id, owner.name, now,
    );
    this.sql.exec(
      'INSERT OR IGNORE INTO decision_tickets (decision_id, ticket_id) VALUES (?, ?)',
      'dec_seed_1',
      'tkt_seed_3',
    );
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/internal/init' && request.method === 'POST') {
      const body = (await request.json()) as {
        projectId: string;
        keyPrefix: string;
        seedOwner?: { id: string; name: string };
      };
      this.seedProject(body.projectId, body.keyPrefix, body.seedOwner);
      return Response.json({ ok: true });
    }

    if (url.pathname === '/internal/snapshot' && request.method === 'GET') {
      const projectId = url.searchParams.get('projectId') || this.getMeta('project_id');
      const userId = url.searchParams.get('userId') || '';
      const role = (url.searchParams.get('role') || 'viewer') as Role;
      const snapshot = await this.buildSnapshot(projectId, userId, role);
      return Response.json(snapshot);
    }

    if (url.pathname === '/internal/disconnect' && request.method === 'POST') {
      const { userId, reason } = (await request.json()) as { userId: string; reason: string };
      for (const ws of this.ctx.getWebSockets()) {
        const meta = ws.deserializeAttachment() as SocketAttachment | null;
        if (meta && meta.userId === userId) {
          this.sendJson(ws, { type: 'kicked', reason });
          try {
            ws.close(4003, reason);
          } catch {
            // ignore
          }
        }
      }
      const projectId = this.getMeta('project_id');
      const { members } = await this.fetchMembersAndRole(projectId);
      this.broadcastPresence(members);
      return Response.json({ ok: true });
    }

    if (url.pathname === '/internal/refresh' && request.method === 'POST') {
      const projectId = this.getMeta('project_id');
      const { members } = await this.fetchMembersAndRole(projectId);
      const roleMap = new Map(members.map((m) => [m.userId, m.role]));
      for (const ws of this.ctx.getWebSockets()) {
        const meta = ws.deserializeAttachment() as SocketAttachment | null;
        if (!meta) continue;
        const updatedRole = roleMap.get(meta.userId);
        if (!updatedRole) {
          this.sendJson(ws, { type: 'kicked', reason: 'Removed from team' });
          try {
            ws.close(4003, 'Removed from team');
          } catch {
            // ignore
          }
        } else {
          ws.serializeAttachment({ ...meta, role: updatedRole } satisfies SocketAttachment);
        }
      }
      this.broadcastPresence(members);
      return Response.json({ ok: true });
    }

    if (url.pathname === '/internal/destroy' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as { reason?: string };
      const reason = body.reason || 'Project deleted';
      for (const ws of this.ctx.getWebSockets()) {
        this.sendJson(ws, { type: 'kicked', reason });
        try {
          ws.close(4003, reason);
        } catch {
          // ignore
        }
      }
      await this.ctx.storage.deleteAll();
      return Response.json({ ok: true });
    }

    if (url.pathname === '/internal/import' && request.method === 'POST') {
      const body = (await request.json()) as {
        projectId: string;
        keyPrefix: string;
        actor: { id: string; name: string };
        role: Role;
        mode: CsvImportMode;
        tickets: CsvImportTicketInput[];
        mutationId?: string;
      };
      if (body.projectId) this.setMeta('project_id', body.projectId);
      if (body.keyPrefix) this.setMeta('key_prefix', body.keyPrefix);

      if (!['append', 'overwrite_columns', 'overwrite_board'].includes(body.mode)) {
        return Response.json({ error: 'Invalid import mode.' }, { status: 400 });
      }
      if (!Array.isArray(body.tickets) || body.tickets.length === 0) {
        return Response.json({ error: 'Provide at least one ticket row to import.' }, { status: 400 });
      }
      if (body.tickets.length > 500) {
        return Response.json({ error: 'Import is limited to 500 tickets at a time.' }, { status: 400 });
      }

      const cleanedTickets = body.tickets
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
        return Response.json({ error: 'No valid ticket rows with titles were found.' }, { status: 400 });
      }

      const mutationId =
        body.mutationId && typeof body.mutationId === 'string' && body.mutationId.length <= 128
          ? body.mutationId
          : `mut_csv_${crypto.randomUUID()}`;

      const seen = this.sql
        .exec('SELECT seq FROM processed_mutations WHERE mutation_id = ? LIMIT 1', mutationId)
        .toArray();
      if (seen.length > 0) {
        const snapshot = await this.buildSnapshot(body.projectId, body.actor.id, body.role);
        return Response.json({
          ok: true,
          mode: body.mode,
          importedCount: 0,
          createdColumnsCount: 0,
          removedTicketsCount: 0,
          snapshot,
        } satisfies CsvImportResult);
      }

      const { members } = await this.fetchMembersAndRole(body.projectId, body.actor.id);
      const validMemberIds = new Set(members.map((m) => m.userId));
      const now = new Date().toISOString();
      let createdColumnsCount = 0;
      let removedTicketsCount = 0;
      let event: SyncEvent | null = null;

      this.ctx.storage.transactionSync(() => {
        const colByLowerTitle = new Map<string, Column>();
        const lastTicketPosByCol = new Map<string, string | null>();
        let lastColPos: string | null = null;

        if (body.mode === 'overwrite_board') {
          const cntRow = this.sql.exec('SELECT COUNT(*) AS cnt FROM tickets').one();
          removedTicketsCount = Number(cntRow['cnt']);
          this.sql.exec('DELETE FROM tickets');
          this.sql.exec('DELETE FROM columns');
        } else {
          const existingCols = sortByPosition(
            this.sql.exec('SELECT * FROM columns').toArray().map((r) => this.mapColumn(r)),
          );
          for (const c of existingCols) {
            colByLowerTitle.set(c.title.trim().toLowerCase(), c);
            lastColPos = c.position;
          }
          const existingTickets = sortByPosition(
            this.sql.exec('SELECT * FROM tickets').toArray().map((r) => this.mapTicket(r)),
          );
          for (const t of existingTickets) {
            lastTicketPosByCol.set(t.columnId, t.position);
          }
        }

        const uniqueColTitles: string[] = [];
        const seenColLower = new Set<string>();
        for (const item of cleanedTickets) {
          const key = item.columnTitle.toLowerCase();
          if (!seenColLower.has(key)) {
            seenColLower.add(key);
            uniqueColTitles.push(item.columnTitle);
          }
        }

        for (const colTitle of uniqueColTitles) {
          const key = colTitle.toLowerCase();
          if (!colByLowerTitle.has(key)) {
            const id = `col_${crypto.randomUUID().slice(0, 12)}`;
            const position = generateKeyBetween(lastColPos, null);
            lastColPos = position;
            this.sql.exec(
              'INSERT INTO columns (id, title, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
              id,
              colTitle,
              position,
              now,
              now,
            );
            colByLowerTitle.set(key, { id, title: colTitle, position, createdAt: now, updatedAt: now });
            lastTicketPosByCol.set(id, null);
            createdColumnsCount += 1;
          }
        }

        if (body.mode === 'overwrite_columns') {
          for (const key of seenColLower) {
            const col = colByLowerTitle.get(key);
            if (!col) continue;
            const cntRow = this.sql
              .exec('SELECT COUNT(*) AS cnt FROM tickets WHERE column_id = ?', col.id)
              .one();
            removedTicketsCount += Number(cntRow['cnt']);
            this.sql.exec('DELETE FROM tickets WHERE column_id = ?', col.id);
            lastTicketPosByCol.set(col.id, null);
          }
        }

        for (const item of cleanedTickets) {
          const col = colByLowerTitle.get(item.columnTitle.toLowerCase())!;
          const prevPos = lastTicketPosByCol.get(col.id) || null;
          const position = generateKeyBetween(prevPos, null);
          lastTicketPosByCol.set(col.id, position);

          const id = `tkt_${crypto.randomUUID().slice(0, 12)}`;
          const ticketKey = this.nextTicketKey();
          const assigneeId = item.assigneeId && validMemberIds.has(item.assigneeId) ? item.assigneeId : null;

          this.sql.exec(
            `INSERT INTO tickets (id, ticket_key, title, description, description_version, column_id, position, assignee_id, priority, labels_json, created_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`,
            id,
            ticketKey,
            item.title,
            item.description,
            col.id,
            position,
            assigneeId,
            item.priority,
            JSON.stringify(item.labels),
            body.actor.id,
            now,
            now,
          );
        }

        const columns = sortByPosition(
          this.sql.exec('SELECT * FROM columns').toArray().map((r) => this.mapColumn(r)),
        );
        const tickets = sortByPosition(
          this.sql.exec('SELECT * FROM tickets').toArray().map((r) => this.mapTicket(r)),
        );

        event = this.recordEvent(
          mutationId,
          body.actor,
          'board.imported',
          {
            mode: body.mode,
            importedCount: cleanedTickets.length,
            createdColumnsCount,
            removedTicketsCount,
            columns,
            tickets,
          },
          now,
        );
      });

      if (event) {
        this.broadcast({ type: 'event', event });
      }

      const snapshot = await this.buildSnapshot(body.projectId, body.actor.id, body.role);
      return Response.json({
        ok: true,
        mode: body.mode,
        importedCount: cleanedTickets.length,
        createdColumnsCount,
        removedTicketsCount,
        snapshot,
      } satisfies CsvImportResult);
    }

    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected WebSocket upgrade', { status: 426 });
    }

    const projectId = request.headers.get('X-Project-Id') || this.getMeta('project_id');
    const keyPrefix = request.headers.get('X-Key-Prefix') || this.getMeta('key_prefix', 'APP');
    const userId = request.headers.get('X-User-Id') || '';
    const userName = request.headers.get('X-User-Name') || '';
    const role = (request.headers.get('X-User-Role') || 'viewer') as Role;
    const lastSeq = Number(url.searchParams.get('lastSeq') || '0');

    if (projectId) this.setMeta('project_id', projectId);
    if (keyPrefix) this.setMeta('key_prefix', keyPrefix);

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ userId, userName, role } satisfies SocketAttachment);

    await this.sendSyncState(server, projectId, lastSeq, userId, role);
    this.broadcastPresence();

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    const meta = ws.deserializeAttachment() as SocketAttachment | null;
    if (!meta) return;

    let msg: ClientWsMessage;
    try {
      msg = JSON.parse(typeof message === 'string' ? message : new TextDecoder().decode(message)) as ClientWsMessage;
    } catch {
      return;
    }

    const projectId = this.getMeta('project_id');

    if (msg.type === 'ping') {
      this.sendJson(ws, { type: 'pong' });
      return;
    }

    if (msg.type === 'sync_request') {
      await this.sendSyncState(ws, projectId, Number(msg.lastSeq || 0), meta.userId, meta.role);
      return;
    }

    if (msg.type === 'mutate') {
      // Re-verify live role from D1 on every single mutation
      const { role } = await this.fetchMembersAndRole(projectId, meta.userId);
      if (!role) {
        this.sendJson(ws, { type: 'kicked', reason: 'No longer a member of this team' });
        try {
          ws.close(4003, 'Removed from team');
        } catch {
          // ignore
        }
        return;
      }

      if (role !== meta.role) {
        meta.role = role;
        ws.serializeAttachment(meta);
      }

      if (role === 'viewer') {
        this.sendJson(ws, {
          type: 'mutation_ack',
          mutationId: msg.mutationId,
          ok: false,
          code: 'FORBIDDEN',
          error: 'Viewers have read-only access and cannot make changes.',
        });
        return;
      }

      this.handleMutation(ws, meta, msg.mutationId, msg.action);
    }
  }

  async webSocketClose() {
    this.broadcastPresence();
  }

  async webSocketError() {
    this.broadcastPresence();
  }

  private recordEvent(
    mutationId: string,
    actor: { id: string; name: string },
    actionType: string,
    payload: unknown,
    now: string,
  ): SyncEvent {
    const row = this.sql
      .exec(
        'INSERT INTO events (mutation_id, actor_id, actor_name, action_type, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING seq',
        mutationId,
        actor.id,
        actor.name,
        actionType,
        JSON.stringify(payload),
        now,
      )
      .one();
    const seq = Number(row['seq']);
    this.sql.exec(
      'INSERT INTO processed_mutations (mutation_id, seq, created_at) VALUES (?, ?, ?)',
      mutationId,
      seq,
      now,
    );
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

  private handleMutation(ws: WebSocket, meta: SocketAttachment, mutationId: string, action: MutationAction) {
    if (!mutationId || typeof mutationId !== 'string' || mutationId.length > 128) {
      this.sendJson(ws, {
        type: 'mutation_ack',
        mutationId: String(mutationId || ''),
        ok: false,
        code: 'INVALID',
        error: 'Invalid mutationId.',
      });
      return;
    }

    const seen = this.sql
      .exec('SELECT seq FROM processed_mutations WHERE mutation_id = ? LIMIT 1', mutationId)
      .toArray();
    if (seen.length > 0) {
      this.sendJson(ws, {
        type: 'mutation_ack',
        mutationId,
        ok: true,
        duplicate: true,
        seq: Number(seen[0]['seq']),
      });
      return;
    }

    const now = new Date().toISOString();
    const actor = { id: meta.userId, name: meta.userName };

    let outcome: {
      event?: SyncEvent;
      ackExtras?: Partial<Extract<ServerWsMessage, { type: 'mutation_ack' }>>;
      rejected?: Extract<ServerWsMessage, { type: 'mutation_ack' }>;
    } = {};

    try {
      this.ctx.storage.transactionSync(() => {
        switch (action.type) {
          case 'column.create': {
            const title = action.payload.title.trim().slice(0, 60);
            if (!title) throw { code: 'INVALID', message: 'Column title is required.' };
            this.sql.exec(
              'INSERT INTO columns (id, title, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
              action.payload.id,
              title,
              action.payload.position,
              now,
              now,
            );
            outcome.event = this.recordEvent(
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
            const col = this.sql.exec('SELECT id FROM columns WHERE id = ?', action.payload.id).toArray();
            if (col.length === 0) throw { code: 'NOT_FOUND', message: 'Column not found.' };
            this.sql.exec('UPDATE columns SET title = ?, updated_at = ? WHERE id = ?', title, now, action.payload.id);
            outcome.event = this.recordEvent(
              mutationId,
              actor,
              'column.updated',
              { id: action.payload.id, title, updatedAt: now },
              now,
            );
            break;
          }

          case 'column.reorder': {
            const col = this.sql.exec('SELECT id FROM columns WHERE id = ?', action.payload.id).toArray();
            if (col.length === 0) throw { code: 'NOT_FOUND', message: 'Column not found.' };
            this.sql.exec(
              'UPDATE columns SET position = ?, updated_at = ? WHERE id = ?',
              action.payload.position,
              now,
              action.payload.id,
            );
            outcome.event = this.recordEvent(
              mutationId,
              actor,
              'column.updated',
              { id: action.payload.id, position: action.payload.position, updatedAt: now },
              now,
            );
            break;
          }

          case 'column.delete': {
            const count = Number(this.sql.exec('SELECT COUNT(*) AS cnt FROM columns').one()['cnt']);
            if (count <= 1) throw { code: 'INVALID', message: 'At least one column must remain.' };
            const col = this.sql.exec('SELECT id FROM columns WHERE id = ?', action.payload.id).toArray();
            if (col.length === 0) throw { code: 'NOT_FOUND', message: 'Column not found.' };

            const fallbackRows = action.payload.moveTicketsToColumnId
              ? this.sql
                  .exec(
                    'SELECT id FROM columns WHERE id = ? AND id != ?',
                    action.payload.moveTicketsToColumnId,
                    action.payload.id,
                  )
                  .toArray()
              : this.sql
                  .exec('SELECT id FROM columns WHERE id != ? ORDER BY position ASC LIMIT 1', action.payload.id)
                  .toArray();
            if (fallbackRows.length === 0) throw { code: 'INVALID', message: 'No target column for remaining tickets.' };
            const targetColId = String(fallbackRows[0]['id']);

            this.sql.exec(
              'UPDATE tickets SET column_id = ?, updated_at = ? WHERE column_id = ?',
              targetColId,
              now,
              action.payload.id,
            );
            this.sql.exec('DELETE FROM columns WHERE id = ?', action.payload.id);
            outcome.event = this.recordEvent(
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
            const col = this.sql.exec('SELECT id FROM columns WHERE id = ?', action.payload.columnId).toArray();
            if (col.length === 0) throw { code: 'NOT_FOUND', message: 'Column not found.' };

            const key = this.nextTicketKey();
            const priority: Priority = ['low', 'medium', 'high', 'urgent'].includes(action.payload.priority)
              ? action.payload.priority
              : 'medium';
            const labels = Array.isArray(action.payload.labels)
              ? action.payload.labels.map((l) => l.trim()).filter(Boolean).slice(0, 10)
              : [];

            this.sql.exec(
              `INSERT INTO tickets (id, ticket_key, title, description, description_version, column_id, position, assignee_id, priority, labels_json, created_by, created_at, updated_at)
               VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
            outcome.ackExtras = { serverTicket: ticket };
            outcome.event = this.recordEvent(mutationId, actor, 'ticket.created', { ticket }, now);
            break;
          }

          case 'ticket.update': {
            const existing = this.getTicketById(action.payload.id);
            if (!existing) throw { code: 'NOT_FOUND', message: 'Ticket not found.' };

            if (action.payload.descriptionUpdate) {
              const { text, baseVersion } = action.payload.descriptionUpdate;
              if (baseVersion !== existing.descriptionVersion) {
                outcome.rejected = {
                  type: 'mutation_ack',
                  mutationId,
                  ok: false,
                  code: 'CONFLICT_DESCRIPTION',
                  error:
                    'Description was updated by another teammate while you were editing. Your draft is preserved below so you can review and retry.',
                  serverTicket: existing,
                };
                return;
              }
              this.sql.exec(
                'UPDATE tickets SET description = ?, description_version = description_version + 1, updated_at = ? WHERE id = ?',
                text,
                now,
                existing.id,
              );
            }

            const f = action.payload.fields || {};
            if (f.title !== undefined) {
              const t = f.title.trim().slice(0, 160);
              if (!t) throw { code: 'INVALID', message: 'Ticket title cannot be empty.' };
              this.sql.exec('UPDATE tickets SET title = ?, updated_at = ? WHERE id = ?', t, now, existing.id);
            }
            if (f.columnId !== undefined) {
              const col = this.sql.exec('SELECT id FROM columns WHERE id = ?', f.columnId).toArray();
              if (col.length === 0) throw { code: 'NOT_FOUND', message: 'Target column not found.' };
              this.sql.exec(
                'UPDATE tickets SET column_id = ?, updated_at = ? WHERE id = ?',
                f.columnId,
                now,
                existing.id,
              );
            }
            if (f.position !== undefined) {
              this.sql.exec(
                'UPDATE tickets SET position = ?, updated_at = ? WHERE id = ?',
                f.position,
                now,
                existing.id,
              );
            }
            if (f.assigneeId !== undefined) {
              this.sql.exec(
                'UPDATE tickets SET assignee_id = ?, updated_at = ? WHERE id = ?',
                f.assigneeId || null,
                now,
                existing.id,
              );
            }
            if (f.priority !== undefined && ['low', 'medium', 'high', 'urgent'].includes(f.priority)) {
              this.sql.exec(
                'UPDATE tickets SET priority = ?, updated_at = ? WHERE id = ?',
                f.priority,
                now,
                existing.id,
              );
            }
            if (f.labels !== undefined) {
              const cleaned = Array.isArray(f.labels)
                ? f.labels.map((l) => l.trim()).filter(Boolean).slice(0, 10)
                : [];
              this.sql.exec(
                'UPDATE tickets SET labels_json = ?, updated_at = ? WHERE id = ?',
                JSON.stringify(cleaned),
                now,
                existing.id,
              );
            }

            const updated = this.getTicketById(existing.id)!;
            outcome.ackExtras = { serverTicket: updated };
            outcome.event = this.recordEvent(
              mutationId,
              actor,
              'ticket.updated',
              {
                id: updated.id,
                fields: f,
                ...(action.payload.descriptionUpdate
                  ? { description: updated.description, descriptionVersion: updated.descriptionVersion }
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
            this.sql.exec('DELETE FROM tickets WHERE id = ?', existing.id);
            outcome.event = this.recordEvent(mutationId, actor, 'ticket.deleted', { id: existing.id }, now);
            break;
          }

          case 'comment.create': {
            const body = action.payload.body.trim().slice(0, 2000);
            if (!body) throw { code: 'INVALID', message: 'Comment cannot be empty.' };
            const ticket = this.getTicketById(action.payload.ticketId);
            if (!ticket) throw { code: 'NOT_FOUND', message: 'Ticket not found.' };

            this.sql.exec(
              'INSERT INTO comments (id, ticket_id, author_id, author_name, body, created_at) VALUES (?, ?, ?, ?, ?, ?)',
              action.payload.id,
              ticket.id,
              actor.id,
              actor.name,
              body,
              now,
            );
            const comment: TicketComment = {
              id: action.payload.id,
              ticketId: ticket.id,
              authorId: actor.id,
              authorName: actor.name,
              body,
              createdAt: now,
            };
            outcome.ackExtras = { serverComment: comment };
            outcome.event = this.recordEvent(mutationId, actor, 'comment.created', { comment }, now);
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
            this.sql.exec(
              `INSERT INTO decisions (id, decision_key, title, decision_text, rationale, status, author_id, author_name, created_at, replaces_id, replaced_by_id)
               VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, NULL, NULL)`,
              action.payload.id,
              key,
              title,
              decisionText,
              rationale,
              actor.id,
              actor.name,
              now,
            );
            for (const ticketId of action.payload.linkedTicketIds || []) {
              if (this.getTicketById(ticketId)) {
                this.sql.exec(
                  'INSERT OR IGNORE INTO decision_tickets (decision_id, ticket_id) VALUES (?, ?)',
                  action.payload.id,
                  ticketId,
                );
              }
            }
            const decision = this.getDecisionById(action.payload.id)!;
            outcome.ackExtras = { serverDecision: decision };
            outcome.event = this.recordEvent(mutationId, actor, 'decision.created', { decision }, now);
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

            this.sql.exec(
              `INSERT INTO decisions (id, decision_key, title, decision_text, rationale, status, author_id, author_name, created_at, replaces_id, replaced_by_id)
               VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, NULL)`,
              n.id,
              key,
              title,
              decisionText,
              rationale,
              actor.id,
              actor.name,
              now,
              oldDec.id,
            );
            this.sql.exec(
              "UPDATE decisions SET status = 'replaced', replaced_by_id = ? WHERE id = ?",
              n.id,
              oldDec.id,
            );
            for (const ticketId of n.linkedTicketIds || []) {
              if (this.getTicketById(ticketId)) {
                this.sql.exec(
                  'INSERT OR IGNORE INTO decision_tickets (decision_id, ticket_id) VALUES (?, ?)',
                  n.id,
                  ticketId,
                );
              }
            }

            const newDecision = this.getDecisionById(n.id)!;
            const updatedOld = this.getDecisionById(oldDec.id)!;
            outcome.ackExtras = { serverDecision: newDecision };
            outcome.event = this.recordEvent(
              mutationId,
              actor,
              'decision.replaced',
              { oldDecision: updatedOld, newDecision },
              now,
            );
            break;
          }
        }
      });

      if (outcome.rejected) {
        this.sendJson(ws, outcome.rejected);
        return;
      }

      if (outcome.event) {
        this.sendJson(ws, {
          type: 'mutation_ack',
          mutationId,
          ok: true,
          seq: outcome.event.seq,
          ...outcome.ackExtras,
        });
        this.broadcast({ type: 'event', event: outcome.event });
      }
    } catch (err: unknown) {
      const typed = err as { code?: 'INVALID' | 'NOT_FOUND' | 'FORBIDDEN'; message?: string };
      this.sendJson(ws, {
        type: 'mutation_ack',
        mutationId,
        ok: false,
        code: typed.code || 'INVALID',
        error: typed.message || 'Could not apply change.',
      });
    }
  }
}
