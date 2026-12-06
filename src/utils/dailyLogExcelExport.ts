/**
 * Excel export for Daily Log — mirrors Content Calendar's approach:
 * export strictly the currently visible/filtered rows client-side (SheetJS),
 * with formula-injection safety via excelSafeCell.
 */
import type XLSXStyle from 'xlsx-js-style';
import type * as XLSXReader from 'xlsx';
import type { DailyLogColumn, DailyLogEntry } from '../types/dailyLog';
import { formatHours } from './logTimeChecks';
import { excelSafeCell } from './safeHttpUrl';
import { htmlToPlainText } from './taskDescriptionHtml';

/**
 * Styled exports use xlsx-js-style, loaded on demand with a dynamic import so
 * opening Daily Log does not download ~300 KB gzip of spreadsheet code. One
 * shared copy is used by Daily Log, Tasks and Content Calendar exports.
 *
 * Uploaded files are parsed with a separate lazily loaded copy of official
 * SheetJS (`xlsx` 0.20.3). Do not parse uploads with xlsx-js-style: 1.2.0
 * still bundles SheetJS 0.18.5, which is affected by CVE-2023-30533 and
 * CVE-2024-22363 on read.
 */
type XlsxLib = typeof XLSXStyle;
let xlsxLib: XlsxLib | null = null;
let xlsxLibPromise: Promise<XlsxLib> | null = null;

function normalizeXlsxModule(mod: unknown): XlsxLib {
  const m = mod as { default?: XlsxLib };
  return m && m.default ? m.default : (mod as XlsxLib);
}

/** Vitest runs in Node (ESM, no `require`): load synchronously so sync builders keep working in tests. */
function loadXlsxLibSyncForTests(): XlsxLib | null {
  if (!import.meta.env.VITEST) return null;
  const proc = (globalThis as { process?: { getBuiltinModule?: (id: string) => { createRequire: (url: string) => (id: string) => unknown } } }).process;
  if (!proc?.getBuiltinModule) return null;
  const nodeRequire = proc.getBuiltinModule('module').createRequire(import.meta.url);
  return normalizeXlsxModule(nodeRequire('xlsx-js-style'));
}

/** Loads the spreadsheet library once (dynamic import) and caches it. */
export function loadXlsxLib(): Promise<XlsxLib> {
  if (xlsxLib) return Promise.resolve(xlsxLib);
  const fromTests = loadXlsxLibSyncForTests();
  if (fromTests) {
    xlsxLib = fromTests;
    return Promise.resolve(xlsxLib);
  }
  if (!xlsxLibPromise) {
    xlsxLibPromise = import('xlsx-js-style').then((mod) => {
      xlsxLib = normalizeXlsxModule(mod);
      return xlsxLib;
    });
  }
  return xlsxLibPromise;
}

/**
 * Warm the spreadsheet library in the background once the page has loaded and the
 * browser is idle, so a later Export/Import click does not wait for the download.
 * Scheduled once per page; skipped in tests.
 */
let xlsxPreloadScheduled = false;
export function scheduleXlsxLibPreload(): void {
  if (xlsxPreloadScheduled || xlsxLib || xlsxLibPromise) return;
  if (typeof window === 'undefined' || import.meta.env.VITEST) return;
  xlsxPreloadScheduled = true;
  const whenIdle = () => {
    const ric = window.requestIdleCallback?.bind(window);
    const start = () => {
      loadXlsxLib().catch(() => {
        // Ignore: the Export/Import path retries the load and surfaces errors.
      });
    };
    if (typeof ric === 'function') ric(start, { timeout: 5000 });
    else window.setTimeout(start, 1500);
  };
  if (document.readyState === 'complete') whenIdle();
  else window.addEventListener('load', whenIdle, { once: true });
}

/** Synchronous access for builders/parsers. Throws if the library has not been loaded yet. */
export function getXlsxLib(): XlsxLib {
  scheduleXlsxLibPreload();
  if (!xlsxLib) {
    const fromTests = loadXlsxLibSyncForTests();
    if (fromTests) xlsxLib = fromTests;
  }
  if (!xlsxLib) {
    // Start the download now so a retry a moment later succeeds.
    loadXlsxLib().catch(() => {});
    throw new Error('The spreadsheet reader is still loading. Please try again in a few seconds.');
  }
  return xlsxLib;
}

type XlsxReaderLib = typeof XLSXReader;
let xlsxReaderLib: XlsxReaderLib | null = null;
let xlsxReaderLibPromise: Promise<XlsxReaderLib> | null = null;

function normalizeXlsxReaderModule(mod: unknown): XlsxReaderLib {
  const m = mod as { default?: XlsxReaderLib };
  return m && m.default ? m.default : (mod as XlsxReaderLib);
}

/** Vitest runs in Node (ESM, no `require`): load synchronously so sync parsers keep working in tests. */
function loadXlsxReaderLibSyncForTests(): XlsxReaderLib | null {
  if (!import.meta.env.VITEST) return null;
  const proc = (globalThis as { process?: { getBuiltinModule?: (id: string) => { createRequire: (url: string) => (id: string) => unknown } } }).process;
  if (!proc?.getBuiltinModule) return null;
  const nodeRequire = proc.getBuiltinModule('module').createRequire(import.meta.url);
  return normalizeXlsxReaderModule(nodeRequire('xlsx'));
}

/** Loads official SheetJS 0.20.3 once (dynamic import) and caches it. For parsing uploads only. */
export function loadXlsxReaderLib(): Promise<XlsxReaderLib> {
  if (xlsxReaderLib) return Promise.resolve(xlsxReaderLib);
  const fromTests = loadXlsxReaderLibSyncForTests();
  if (fromTests) {
    xlsxReaderLib = fromTests;
    return Promise.resolve(xlsxReaderLib);
  }
  if (!xlsxReaderLibPromise) {
    xlsxReaderLibPromise = import('xlsx').then((mod) => {
      xlsxReaderLib = normalizeXlsxReaderModule(mod);
      return xlsxReaderLib;
    });
  }
  return xlsxReaderLibPromise;
}

/**
 * Warm the import parser in the background once the page has loaded and the
 * browser is idle, so a later Import click does not wait for the download.
 * Scheduled once per page; skipped in tests. Separate from the export-library preload.
 */
let xlsxReaderPreloadScheduled = false;
export function scheduleXlsxReaderLibPreload(): void {
  if (xlsxReaderPreloadScheduled || xlsxReaderLib || xlsxReaderLibPromise) return;
  if (typeof window === 'undefined' || import.meta.env.VITEST) return;
  xlsxReaderPreloadScheduled = true;
  const whenIdle = () => {
    const ric = window.requestIdleCallback?.bind(window);
    const start = () => {
      loadXlsxReaderLib().catch(() => {
        // Ignore: the Import path retries the load and surfaces errors.
      });
    };
    if (typeof ric === 'function') ric(start, { timeout: 5000 });
    else window.setTimeout(start, 1500);
  };
  if (document.readyState === 'complete') whenIdle();
  else window.addEventListener('load', whenIdle, { once: true });
}

/** Synchronous access for upload parsers. Throws if the reader has not been loaded yet. */
export function getXlsxReaderLib(): XlsxReaderLib {
  scheduleXlsxReaderLibPreload();
  if (!xlsxReaderLib) {
    const fromTests = loadXlsxReaderLibSyncForTests();
    if (fromTests) xlsxReaderLib = fromTests;
  }
  if (!xlsxReaderLib) {
    // Start the download now so a retry a moment later succeeds.
    loadXlsxReaderLib().catch(() => {});
    throw new Error('The spreadsheet reader is still loading. Please try again in a few seconds.');
  }
  return xlsxReaderLib;
}

export interface DailyLogExportMeta {
  periodLabel: string;
  startDate?: string;
  endDate?: string;
  department: string;
  exportedBy: string;
  exportedByRole?: string;
  companyName?: string;
  /** Active UI filters beyond date/dept (search, person, column filters). */
  filterSummary?: string;
  viewMode?: 'log' | 'sheet';
}

const STANDARD_COL_WIDTHS: Record<string, number> = {
  date: 12,
  resource_name: 22,
  role: 18,
  department: 22,
  client_project: 20,
  task_description: 48,
  task_type: 16,
  task_status: 14,
  revisions_done: 36,
  deliverables: 36,
  hours_utilized: 14,
  remarks: 28,
};

function getCellValue(entry: DailyLogEntry, key: string): string | number {
  const raw = (entry as unknown as Record<string, unknown>)[key] ?? entry.custom_fields?.[key];

  if (key === 'hours_utilized') {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return '';
    return formatHours(n);
  }

  if (raw === undefined || raw === null) return '';

  if (key === 'task_description') {
    return excelSafeCell(htmlToPlainText(String(raw)));
  }

  if (key === 'deliverables') {
    const text = String(raw).trim();
    return excelSafeCell(
      text
        .split('|')
        .map((part) => part.trim())
        .filter(Boolean)
        .join('\n'),
    );
  }

  return excelSafeCell(raw);
}

function compareEntries(a: DailyLogEntry, b: DailyLogEntry): number {
  const dateCmp = String(a.date || '').localeCompare(String(b.date || ''));
  if (dateCmp !== 0) return dateCmp;
  const nameCmp = String(a.resource_name || '').localeCompare(String(b.resource_name || ''));
  if (nameCmp !== 0) return nameCmp;
  return String(a.client_project || '').localeCompare(String(b.client_project || ''));
}

function safeFilenamePart(value: string): string {
  return value.replace(/[<>:"/\\|?*]+/g, '').replace(/\s+/g, '_').replace(/_+/g, '_').slice(0, 40);
}

export function buildDailyLogFilename(meta: DailyLogExportMeta): string {
  const prefix = safeFilenamePart(meta.companyName || 'Company');
  const range =
    meta.startDate && meta.endDate
      ? meta.startDate === meta.endDate
        ? meta.startDate
        : `${meta.startDate}_to_${meta.endDate}`
      : safeFilenamePart(meta.periodLabel);
  const dept =
    meta.department && meta.department !== 'All' ? `_${safeFilenamePart(meta.department)}` : '';
  return `${prefix}_Daily_Log_${range}${dept}.xlsx`;
}

export interface DailyLogWorkbookBuild {
  filename: string;
  sheetData: (string | number)[][];
  workbook: import('xlsx-js-style').WorkBook;
}

/**
 * Build a Daily Log workbook from the visible/filtered rows (no download).
 * Used by exportDailyLogWorkbook and by tests / sample generation.
 */
export function buildDailyLogWorkbook(
  entries: DailyLogEntry[],
  columns: DailyLogColumn[],
  meta: DailyLogExportMeta,
): DailyLogWorkbookBuild {
  const companyName = meta.companyName || '';
  const exportCols = columns.length > 0 ? columns : [];
  const sorted = [...entries].sort(compareEntries);

  const people = new Set(sorted.map((e) => e.resource_name).filter(Boolean));
  const projects = new Set(sorted.map((e) => e.client_project).filter(Boolean));
  const completed = sorted.filter((e) => e.task_status === 'Completed').length;
  const incomplete = sorted.filter((e) => e.task_status === 'Incomplete').length;
  const blockers = sorted.filter((e) => e.task_status === 'Blocker').length;
  const totalHours = sorted.reduce((sum, e) => {
    const n = Number(e.hours_utilized);
    return sum + (Number.isFinite(n) ? n : 0);
  }, 0);

  const periodRange =
    meta.startDate && meta.endDate
      ? meta.startDate === meta.endDate
        ? meta.startDate
        : `${meta.startDate} – ${meta.endDate}`
      : meta.periodLabel;

  const sheetData: (string | number)[][] = [];

  sheetData.push([companyName ? `${companyName.toUpperCase()} — DAILY LOG EXPORT` : 'DAILY LOG EXPORT']);
  sheetData.push([
    `Period: ${meta.periodLabel}`,
    `Dates: ${periodRange}`,
    `Department: ${meta.department || 'All'}`,
  ]);
  const generatedRow = [
    `Generated: ${new Date().toLocaleString()}`,
    `Exported by: ${meta.exportedBy}${meta.exportedByRole ? ` (${meta.exportedByRole})` : ''}`,
  ];
  if (meta.viewMode) {
    generatedRow.push(`View: ${meta.viewMode === 'sheet' ? 'Sheet' : 'Log'}`);
  }
  sheetData.push(generatedRow);
  if (meta.filterSummary) {
    sheetData.push([`Filters: ${meta.filterSummary}`]);
  }
  sheetData.push([
    `Entries: ${sorted.length}`,
    `People: ${people.size}`,
    `Projects: ${projects.size}`,
    `Hours: ${formatHours(totalHours)}`,
    `Completed: ${completed}`,
    `Incomplete: ${incomplete}`,
    `Blockers: ${blockers}`,
  ]);
  sheetData.push([]);

  const headerRowIndex = sheetData.length;
  const headers = ['#', ...exportCols.map((col) => col.label)];
  sheetData.push(headers);

  sorted.forEach((entry, idx) => {
    sheetData.push([
      idx + 1,
      ...exportCols.map((col) => getCellValue(entry, col.key)),
    ]);
  });

  sheetData.push([]);
  const totals: (string | number)[] = [''];
  exportCols.forEach((col, colIdx) => {
    if (col.key === 'hours_utilized') {
      totals.push(formatHours(totalHours));
    } else if (colIdx === 0) {
      totals.push('TOTAL');
    } else {
      totals.push('');
    }
  });
  sheetData.push(totals);

  const ws = getXlsxLib().utils.aoa_to_sheet(sheetData);
  const lastCol = headers.length - 1;

  ws['!merges'] = [
    { s: { r: 0, c: 0 }, e: { r: 0, c: Math.max(lastCol, 3) } },
  ];

  ws['!cols'] = [
    { wch: 5 },
    ...exportCols.map((col) => ({
      wch: STANDARD_COL_WIDTHS[col.key] || Math.min(Math.max(Number(col.width) / 8 || 18, 12), 48),
    })),
  ];

  ws['!views'] = [
    {
      state: 'frozen',
      ySplit: headerRowIndex + 1,
      topLeftCell: getXlsxLib().utils.encode_cell({ r: headerRowIndex + 1, c: 0 }),
      activePane: 'bottomLeft',
    },
  ];
  ws['!autofilter'] = {
    ref: getXlsxLib().utils.encode_range({
      s: { r: headerRowIndex, c: 0 },
      e: { r: headerRowIndex + sorted.length, c: lastCol },
    }),
  };

  const wb = getXlsxLib().utils.book_new();
  getXlsxLib().utils.book_append_sheet(wb, ws, 'Daily Log');

  return {
    filename: buildDailyLogFilename(meta),
    sheetData,
    workbook: wb,
  };
}

/**
 * Exports strictly the currently visible/filtered Daily Log rows to Excel.
 * Runs in-browser (same pattern as Content Calendar export).
 */
export async function exportDailyLogWorkbook(
  entries: DailyLogEntry[],
  columns: DailyLogColumn[],
  meta: DailyLogExportMeta,
): Promise<string> {
  const XLSX = await loadXlsxLib();
  const { filename, workbook } = buildDailyLogWorkbook(entries, columns, meta);
  XLSX.writeFile(workbook, filename);
  return filename;
}
