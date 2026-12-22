import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Download, FileSpreadsheet, Upload, X } from 'lucide-react';
import type {
  Column,
  CsvImportMode,
  CsvImportResult,
  TeamMember,
  Ticket,
} from '../../shared/types';
import { api } from '../lib/api';
import {
  autoDetectMapping,
  buildImportTickets,
  buildTemplateCsv,
  parseCsv,
  type CsvColumnMapping,
  type ParsedCsvData,
} from '../lib/csvImport';
import { TextureButton } from './TextureButton';

interface ImportCsvModalProps {
  projectId: string;
  projectName: string;
  columns: Column[];
  tickets: Ticket[];
  members: TeamMember[];
  onImported: (result: CsvImportResult) => void;
  onClose: () => void;
}

const PRIORITY_TEXT_CLASS: Record<string, string> = {
  urgent: 'text-[#B91C1C]',
  high: 'text-[#B45309]',
  medium: 'text-[#5B6472]',
  low: 'text-[#6B7482]',
};

export function ImportCsvModal({
  projectId,
  projectName,
  columns,
  tickets,
  members,
  onImported,
  onClose,
}: ImportCsvModalProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [fileName, setFileName] = useState<string>('');
  const [parsed, setParsed] = useState<ParsedCsvData | null>(null);
  const [mapping, setMapping] = useState<CsvColumnMapping>({
    title: '',
    column: '',
    description: '',
    priority: '',
    labels: '',
    assignee: '',
  });
  const [defaultColumnTitle, setDefaultColumnTitle] = useState<string>(columns[0]?.title || 'To do');
  const [mode, setMode] = useState<CsvImportMode>('append');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleFileSelected = async (file: File | null) => {
    if (!file) return;
    setError(null);
    if (file.size > 5 * 1024 * 1024) {
      setError('CSV file must be smaller than 5 MB.');
      return;
    }
    try {
      const text = await file.text();
      const data = parseCsv(text);
      if (data.headers.length === 0 || data.rows.length === 0) {
        setError('This CSV appears empty. Include a header row and at least one ticket row.');
        setParsed(null);
        setFileName('');
        return;
      }
      setFileName(file.name);
      setParsed(data);
      setMapping(autoDetectMapping(data.headers));
    } catch {
      setError('Could not read the selected CSV file.');
    }
  };

  const handleDownloadTemplate = () => {
    const csv = buildTemplateCsv(columns.map((c) => c.title));
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'ledgerboard-tickets-template.csv';
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const preview = useMemo(() => {
    if (!parsed) return null;
    const { tickets: mapped, skippedCount } = buildImportTickets(
      parsed,
      mapping,
      defaultColumnTitle,
      members,
    );
    const existingByLower = new Map(columns.map((c) => [c.title.trim().toLowerCase(), c]));
    const countByCol = new Map<string, { title: string; count: number; exists: boolean }>();
    for (const t of mapped) {
      const key = t.columnTitle.toLowerCase();
      const existing = countByCol.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        countByCol.set(key, {
          title: t.columnTitle,
          count: 1,
          exists: existingByLower.has(key),
        });
      }
    }

    const matchedColIds = new Set<string>();
    for (const key of countByCol.keys()) {
      const match = existingByLower.get(key);
      if (match) matchedColIds.add(match.id);
    }

    const ticketsToRemove =
      mode === 'overwrite_board'
        ? tickets.length
        : mode === 'overwrite_columns'
          ? tickets.filter((t) => matchedColIds.has(t.columnId)).length
          : 0;

    return {
      mapped,
      skippedCount,
      columnSummaries: Array.from(countByCol.values()),
      ticketsToRemove,
    };
  }, [columns, defaultColumnTitle, mapping, members, mode, parsed, tickets]);

  const handleImport = async () => {
    if (!preview || preview.mapped.length === 0) return;
    setError(null);
    setSubmitting(true);
    try {
      const mutationId =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? `mut_csv_${crypto.randomUUID()}`
          : `mut_csv_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;

      const result = await api.importProjectCsv(projectId, {
        mutationId,
        mode,
        tickets: preview.mapped,
      });
      onImported(result);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not import CSV tickets.');
    } finally {
      setSubmitting(false);
    }
  };

  const mappingFields: Array<{
    key: keyof CsvColumnMapping;
    label: string;
    required?: boolean;
  }> = [
    { key: 'title', label: 'Title', required: true },
    { key: 'column', label: 'Kanban column' },
    { key: 'priority', label: 'Priority' },
    { key: 'labels', label: 'Labels' },
    { key: 'description', label: 'Description' },
    { key: 'assignee', label: 'Assignee (email or name)' },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#1C2430]/35 p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Import tickets from CSV"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[680px] max-h-[92dvh] sm:max-h-[90vh] bg-white border border-[#E3E6EB] rounded-t-2xl sm:rounded-lg shadow-[0_20px_50px_rgba(28,36,48,0.18)] flex flex-col overflow-hidden pb-safe"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sm:hidden w-9 h-1 rounded-full bg-[#D1D6DE] mx-auto mt-2.5" aria-hidden="true" />

        <div className="flex items-center justify-between px-4 sm:px-6 py-3.5 sm:py-4 border-b border-[#E3E6EB]">
          <div className="min-w-0">
            <h2 className="text-[16px] font-semibold text-[#1C2430]">Import tickets from CSV</h2>
            <p className="text-[12px] text-[#5B6472] truncate">
              Project: {projectName} · Up to 500 tickets per upload
            </p>
          </div>
          <TextureButton
            variant="icon"
            size="icon"
            onClick={onClose}
            aria-label="Close CSV import dialog"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </TextureButton>
        </div>

        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5">
          {/* File picker */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[13px] font-medium text-[#1C2430]">1. Choose CSV file</span>
              <button
                type="button"
                onClick={handleDownloadTemplate}
                className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#2F6FED] hover:underline cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Download template</span>
              </button>
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              onChange={(e) => {
                handleFileSelected(e.target.files?.[0] || null);
                e.target.value = '';
              }}
            />

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                handleFileSelected(e.dataTransfer.files?.[0] || null);
              }}
              className="w-full p-4 rounded-lg border border-dashed border-[#CBD1DB] bg-[#F7F8FA] hover:border-[#2F6FED] hover:bg-[#EEF3FE]/50 transition-colors flex items-center justify-between gap-3 text-left cursor-pointer"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-9 h-9 rounded-lg bg-white border border-[#E3E6EB] flex items-center justify-center shrink-0">
                  {parsed ? (
                    <FileSpreadsheet className="w-4 h-4 text-[#2F6FED]" aria-hidden="true" />
                  ) : (
                    <Upload className="w-4 h-4 text-[#5B6472]" aria-hidden="true" />
                  )}
                </div>
                <div className="min-w-0">
                  <div className="text-[13px] font-medium text-[#1C2430] truncate">
                    {fileName || 'Click to choose a .csv file or drag it here'}
                  </div>
                  <div className="text-[12px] text-[#5B6472]">
                    {parsed
                      ? `${parsed.rows.length} rows · ${parsed.headers.length} columns detected`
                      : 'Headers: title, column (or status), priority, labels, description, assignee'}
                  </div>
                </div>
              </div>
              <span className="text-[12px] font-medium text-[#2F6FED] shrink-0">
                {parsed ? 'Change' : 'Browse'}
              </span>
            </button>
          </div>

          {error && (
            <div
              role="alert"
              className="p-3 rounded-lg border border-[#F3C6C6] bg-[#FDF2F2] text-[13px] text-[#991B1B]"
            >
              {error}
            </div>
          )}

          {parsed && preview && (
            <>
              {/* Column mapping */}
              <div className="space-y-3 pt-4 border-t border-[#E3E6EB]">
                <div className="text-[13px] font-medium text-[#1C2430]">2. Map CSV fields</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {mappingFields.map((field) => (
                    <label key={field.key} className="block space-y-1">
                      <span className="text-[12px] text-[#5B6472]">
                        {field.label}
                        {field.required && <span className="text-[#B91C1C]"> *</span>}
                      </span>
                      <select
                        value={mapping[field.key]}
                        onChange={(e) =>
                          setMapping((prev) => ({ ...prev, [field.key]: e.target.value }))
                        }
                        className="w-full h-9 px-2.5 rounded-lg border border-[#E3E6EB] bg-white text-[13px] text-[#1C2430] cursor-pointer"
                      >
                        <option value="">{field.required ? 'Select column…' : '— Skip —'}</option>
                        {parsed.headers.map((h) => (
                          <option key={h} value={h}>
                            {h}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
                </div>

                <label className="block space-y-1 sm:max-w-[280px]">
                  <span className="text-[12px] text-[#5B6472]">
                    Default column when CSV cell is empty
                  </span>
                  <input
                    type="text"
                    value={defaultColumnTitle}
                    onChange={(e) => setDefaultColumnTitle(e.target.value)}
                    placeholder="To do"
                    className="w-full h-9 px-3 rounded-lg border border-[#E3E6EB] bg-white text-[13px] text-[#1C2430]"
                  />
                </label>
              </div>

              {/* Overwrite options */}
              <div className="space-y-3 pt-4 border-t border-[#E3E6EB]">
                <div className="text-[13px] font-medium text-[#1C2430]">
                  3. Kanban column data option
                </div>
                <div className="space-y-2">
                  {(
                    [
                      {
                        value: 'append',
                        title: 'Keep existing board data (append)',
                        desc: 'Add imported tickets to existing columns and create any new columns from the CSV.',
                      },
                      {
                        value: 'overwrite_columns',
                        title: 'Overwrite matched Kanban columns',
                        desc: 'Replace existing tickets inside columns present in the CSV. Unmatched columns stay untouched.',
                      },
                      {
                        value: 'overwrite_board',
                        title: 'Overwrite entire Kanban board',
                        desc: 'Replace all existing columns and tickets with only the columns and tickets in this CSV.',
                      },
                    ] as const
                  ).map((opt) => (
                    <label
                      key={opt.value}
                      className={`flex items-start gap-2.5 p-3 rounded-lg border cursor-pointer transition-colors ${
                        mode === opt.value
                          ? 'border-[#2F6FED] bg-[#EEF3FE]/55'
                          : 'border-[#E3E6EB] bg-white hover:border-[#CBD1DB]'
                      }`}
                    >
                      <input
                        type="radio"
                        name="csv-import-mode"
                        value={opt.value}
                        checked={mode === opt.value}
                        onChange={() => setMode(opt.value)}
                        className="mt-0.5 accent-[#2F6FED]"
                      />
                      <div className="min-w-0">
                        <div className="text-[13px] font-medium text-[#1C2430]">{opt.title}</div>
                        <div className="text-[12px] text-[#5B6472] mt-0.5">{opt.desc}</div>
                      </div>
                    </label>
                  ))}
                </div>

                {preview.ticketsToRemove > 0 && (
                  <div className="p-3 rounded-lg border border-[#F3D8A8] bg-[#FFFBEB] flex items-start gap-2 text-[12px] text-[#92400E]">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>
                      This will remove <strong>{preview.ticketsToRemove}</strong> existing{' '}
                      {preview.ticketsToRemove === 1 ? 'ticket' : 'tickets'}
                      {mode === 'overwrite_board' ? ' and replace all columns' : ' in matched columns'}{' '}
                      before importing <strong>{preview.mapped.length}</strong> new rows. Comments and
                      ticket links on removed tickets will also be cleared.
                    </span>
                  </div>
                )}
              </div>

              {/* Preview */}
              <div className="space-y-2.5 pt-4 border-t border-[#E3E6EB]">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
                  <span className="font-medium text-[#1C2430]">
                    Preview ({preview.mapped.length} ready
                    {preview.skippedCount > 0 ? `, ${preview.skippedCount} skipped` : ''})
                  </span>
                  <span className="text-[12px] text-[#5B6472]">
                    Columns:{' '}
                    {preview.columnSummaries
                      .map((c) => `${c.title} (${c.count}${c.exists ? '' : ', new'})`)
                      .join(' · ')}
                  </span>
                </div>

                <div className="overflow-x-auto border border-[#E3E6EB] rounded-lg">
                  <table className="w-full text-left text-[12px]">
                    <thead className="bg-[#F7F8FA] text-[#5B6472] border-b border-[#E3E6EB]">
                      <tr>
                        <th className="px-3 py-2 font-medium">Title</th>
                        <th className="px-3 py-2 font-medium">Column</th>
                        <th className="px-3 py-2 font-medium">Priority</th>
                        <th className="px-3 py-2 font-medium">Labels</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E3E6EB]">
                      {preview.mapped.slice(0, 5).map((row, idx) => (
                        <tr key={idx} className="bg-white">
                          <td className="px-3 py-2 text-[#1C2430] max-w-[240px] truncate">
                            {row.title}
                          </td>
                          <td className="px-3 py-2 text-[#5B6472] whitespace-nowrap">
                            {row.columnTitle}
                          </td>
                          <td
                            className={`px-3 py-2 capitalize whitespace-nowrap ${PRIORITY_TEXT_CLASS[row.priority || 'medium']}`}
                          >
                            {row.priority}
                          </td>
                          <td className="px-3 py-2 text-[#5B6472] truncate max-w-[140px]">
                            {row.labels && row.labels.length > 0 ? row.labels.join(', ') : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {preview.mapped.length > 5 && (
                  <p className="text-[12px] text-[#5B6472]">
                    Showing first 5 of {preview.mapped.length} tickets.
                  </p>
                )}
              </div>
            </>
          )}
        </div>

        <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-end gap-2 px-4 sm:px-6 py-3.5 border-t border-[#E3E6EB] bg-[#F7F8FA]/60">
          <TextureButton variant="minimal" size="default" onClick={onClose} className="w-full sm:w-auto">
            Cancel
          </TextureButton>
          <TextureButton
            variant={mode === 'append' ? 'accent' : 'destructive'}
            size="default"
            disabled={submitting || !preview || preview.mapped.length === 0}
            onClick={handleImport}
            className="w-full sm:w-auto"
          >
            <Upload className="w-3.5 h-3.5" aria-hidden="true" />
            <span>
              {submitting
                ? 'Importing...'
                : !preview || preview.mapped.length === 0
                  ? 'Import tickets'
                  : mode === 'overwrite_board'
                    ? `Replace board (${preview.mapped.length})`
                    : mode === 'overwrite_columns'
                      ? `Overwrite columns (${preview.mapped.length})`
                      : `Import ${preview.mapped.length} ${preview.mapped.length === 1 ? 'ticket' : 'tickets'}`}
            </span>
          </TextureButton>
        </div>
      </div>
    </div>
  );
}
