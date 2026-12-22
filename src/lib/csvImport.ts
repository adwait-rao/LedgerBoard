import type { CsvImportTicketInput, Priority, TeamMember } from '../../shared/types';

export interface ParsedCsvData {
  headers: string[];
  rows: string[][];
}

export interface CsvColumnMapping {
  title: string;
  column: string;
  description: string;
  priority: string;
  labels: string;
  assignee: string;
}

const MAX_IMPORT_ROWS = 500;

/**
 * RFC 4180 CSV parser handling quoted fields, escaped quotes, embedded newlines,
 * CRLF/LF line endings, and leading UTF-8 BOM.
 */
export function parseCsv(rawText: string): ParsedCsvData {
  const text = rawText.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(cell);
      if (row.some((v) => v.trim().length > 0)) rows.push(row);
      row = [];
      cell = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      row.push(cell);
      if (row.some((v) => v.trim().length > 0)) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  row.push(cell);
  if (row.some((v) => v.trim().length > 0)) rows.push(row);

  if (rows.length === 0) {
    return { headers: [], rows: [] };
  }

  const headers = rows[0].map((h, idx) => h.trim() || `Column ${idx + 1}`);
  const dataRows = rows.slice(1).slice(0, MAX_IMPORT_ROWS);
  return { headers, rows: dataRows };
}

function normalizeHeader(h: string): string {
  return h.toLowerCase().replace(/[^a-z0-9]/g, '');
}

const FIELD_ALIASES: Record<keyof CsvColumnMapping, string[]> = {
  title: ['title', 'summary', 'name', 'task', 'ticket', 'issue', 'subject', 'card'],
  column: [
    'column',
    'status',
    'kanbancolumn',
    'columnname',
    'stage',
    'lane',
    'list',
    'state',
    'boardcolumn',
  ],
  description: ['description', 'desc', 'details', 'body', 'notes', 'content'],
  priority: ['priority', 'severity', 'urgency', 'importance'],
  labels: ['labels', 'label', 'tags', 'tag', 'categories', 'category'],
  assignee: ['assignee', 'assigneeemail', 'owner', 'assignedto', 'member', 'user'],
};

export function autoDetectMapping(headers: string[]): CsvColumnMapping {
  const mapping: CsvColumnMapping = {
    title: '',
    column: '',
    description: '',
    priority: '',
    labels: '',
    assignee: '',
  };

  const normalized = headers.map((h) => ({ raw: h, key: normalizeHeader(h) }));

  (Object.keys(FIELD_ALIASES) as Array<keyof CsvColumnMapping>).forEach((field) => {
    const aliases = FIELD_ALIASES[field];
    const exact = normalized.find((h) => aliases.includes(h.key));
    if (exact) {
      mapping[field] = exact.raw;
    }
  });

  if (!mapping.title && headers.length > 0) {
    mapping.title = headers[0];
  }

  return mapping;
}

export function normalizePriority(raw: string): Priority {
  const v = raw.trim().toLowerCase();
  if (!v) return 'medium';
  if (['urgent', 'critical', 'blocker', 'p0', 'highest', 'sev0', 'sev1'].includes(v)) {
    return 'urgent';
  }
  if (['high', 'p1', 'important', 'major', 'sev2'].includes(v)) {
    return 'high';
  }
  if (['low', 'minor', 'trivial', 'p3', 'p4', 'lowest'].includes(v)) {
    return 'low';
  }
  return 'medium';
}

export function parseLabels(raw: string): string[] {
  if (!raw.trim()) return [];
  return raw
    .split(/[;|,]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 10);
}

export function buildImportTickets(
  parsed: ParsedCsvData,
  mapping: CsvColumnMapping,
  defaultColumnTitle: string,
  members: TeamMember[],
): { tickets: CsvImportTicketInput[]; skippedCount: number } {
  const idxOf = (headerName: string) =>
    headerName ? parsed.headers.indexOf(headerName) : -1;

  const titleIdx = idxOf(mapping.title);
  const colIdx = idxOf(mapping.column);
  const descIdx = idxOf(mapping.description);
  const prioIdx = idxOf(mapping.priority);
  const labelsIdx = idxOf(mapping.labels);
  const assigneeIdx = idxOf(mapping.assignee);

  const memberByEmail = new Map(members.map((m) => [m.email.toLowerCase(), m.userId]));
  const memberByName = new Map(members.map((m) => [m.name.toLowerCase(), m.userId]));

  const tickets: CsvImportTicketInput[] = [];
  let skippedCount = 0;

  for (const row of parsed.rows) {
    const title = titleIdx >= 0 ? (row[titleIdx] || '').trim() : '';
    if (!title) {
      skippedCount += 1;
      continue;
    }

    const rawCol = colIdx >= 0 ? (row[colIdx] || '').trim() : '';
    const columnTitle = (rawCol || defaultColumnTitle || 'To do').slice(0, 60);
    const description = descIdx >= 0 ? (row[descIdx] || '').trim() : '';
    const priority = prioIdx >= 0 ? normalizePriority(row[prioIdx] || '') : 'medium';
    const labels = labelsIdx >= 0 ? parseLabels(row[labelsIdx] || '') : [];

    let assigneeId: string | null = null;
    if (assigneeIdx >= 0) {
      const rawAssignee = (row[assigneeIdx] || '').trim().toLowerCase();
      if (rawAssignee) {
        assigneeId = memberByEmail.get(rawAssignee) || memberByName.get(rawAssignee) || null;
      }
    }

    tickets.push({
      title: title.slice(0, 160),
      description,
      columnTitle,
      priority,
      labels,
      assigneeId,
    });
  }

  return { tickets, skippedCount };
}

export function buildTemplateCsv(columnTitles: string[]): string {
  const c1 = columnTitles[0] || 'To do';
  const c2 = columnTitles[1] || 'Doing';
  const c3 = columnTitles[2] || 'Done';
  const escape = (v: string) => `"${v.replace(/"/g, '""')}"`;

  return [
    'title,column,priority,labels,description,assignee',
    `${escape('Audit mobile toolbar spacing')},${escape(c1)},high,${escape('ui,mobile')},${escape('Check safe area insets on iOS Safari.')},`,
    `${escape('Wire CSV import endpoint')},${escape(c2)},urgent,${escape('backend,sync')},${escape('Support append and overwrite column modes.')},`,
    `${escape('Ship owner delete controls')},${escape(c3)},medium,${escape('teams')},${escape('Disconnect open sockets when deleting a project or team.')},`,
  ].join('\n');
}
