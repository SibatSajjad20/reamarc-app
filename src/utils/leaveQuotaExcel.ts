/**
 * Styled leave-quota workbook for HR/admin export.
 * Uses xlsx-js-style so Excel keeps grouped headers, freeze panes, and number formats.
 */
import type { LeaveBalance } from '../types/attendance';
import { excelSafeCell } from './safeHttpUrl';
import { getXlsxLib, loadXlsxLib } from './dailyLogExcelExport';

export const LEAVE_QUOTA_COLUMNS = [
  { key: 'employee', header: 'Employee', group: 'IDENTITY', width: 26, align: 'left' as const },
  { key: 'department', header: 'Department', group: 'IDENTITY', width: 18, align: 'left' as const },
  { key: 'annual_entitled', header: 'Quota', group: 'ANNUAL', width: 10, align: 'center' as const },
  { key: 'annual_used_opening', header: 'Opening taken', group: 'ANNUAL', width: 14, align: 'center' as const },
  { key: 'annual_used_in_app', header: 'In-app used', group: 'ANNUAL', width: 13, align: 'center' as const },
  { key: 'annual_pending', header: 'Pending', group: 'ANNUAL', width: 10, align: 'center' as const },
  { key: 'annual_remaining', header: 'Remaining', group: 'ANNUAL', width: 12, align: 'center' as const },
  { key: 'sick_entitled', header: 'Quota', group: 'SICK', width: 10, align: 'center' as const },
  { key: 'sick_used_opening', header: 'Opening taken', group: 'SICK', width: 14, align: 'center' as const },
  { key: 'sick_used_in_app', header: 'In-app used', group: 'SICK', width: 13, align: 'center' as const },
  { key: 'sick_pending', header: 'Pending', group: 'SICK', width: 10, align: 'center' as const },
  { key: 'sick_remaining', header: 'Remaining', group: 'SICK', width: 12, align: 'center' as const },
  { key: 'undertime_days_deducted', header: 'Days deducted', group: 'UNDERTIME', width: 14, align: 'center' as const },
  { key: 'carried_undertime_hours', header: 'Carried hours', group: 'UNDERTIME', width: 14, align: 'center' as const },
] as const;

const GROUP_THEME: Record<string, { bar: string; header: string; text: string }> = {
  IDENTITY: { bar: '334155', header: 'E2E8F0', text: '1E293B' },
  ANNUAL: { bar: '1D4ED8', header: 'DBEAFE', text: '1E3A8A' },
  SICK: { bar: '0F766E', header: 'CCFBF1', text: '115E59' },
  UNDERTIME: { bar: 'C2410C', header: 'FFEDD5', text: '9A3412' },
};

const THIN = { style: 'thin' as const, color: { rgb: 'CBD5E1' } };
const BORDER = { top: THIN, bottom: THIN, left: THIN, right: THIN };
const NUMBER_KEYS = new Set(
  LEAVE_QUOTA_COLUMNS.filter((c) => c.key !== 'employee' && c.key !== 'department').map((c) => c.key),
);

export type LeaveQuotaExportRow = {
  employee: string;
  department: string;
  annual_entitled: number;
  annual_used_opening: number;
  annual_used_in_app: number;
  annual_pending: number;
  annual_remaining: number;
  sick_entitled: number;
  sick_used_opening: number;
  sick_used_in_app: number;
  sick_pending: number;
  sick_remaining: number;
  undertime_days_deducted: number;
  carried_undertime_hours: number;
  year: number;
};

function num(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

export function remainingAnnual(row: Pick<
  LeaveBalance,
  | 'annual_entitled'
  | 'annual_used_opening'
  | 'annual_used_in_app'
  | 'annual_pending'
  | 'undertime_days_deducted'
>): number {
  return num(
    num(row.annual_entitled) -
      num(row.annual_used_opening) -
      num(row.annual_used_in_app) -
      num(row.undertime_days_deducted) -
      num(row.annual_pending),
  );
}

export function remainingSick(
  row: Pick<LeaveBalance, 'sick_entitled' | 'sick_used_opening' | 'sick_used_in_app' | 'sick_pending'>,
): number {
  return num(
    num(row.sick_entitled) - num(row.sick_used_opening) - num(row.sick_used_in_app) - num(row.sick_pending),
  );
}

export function mapLeaveBalancesForExport(balances: LeaveBalance[]): LeaveQuotaExportRow[] {
  return [...balances]
    .map((row) => ({
      employee: String(row.user_name || row.user_id || '').trim() || 'Unknown',
      department: String(row.department || '').trim() || '—',
      annual_entitled: num(row.annual_entitled),
      annual_used_opening: num(row.annual_used_opening),
      annual_used_in_app: num(row.annual_used_in_app),
      annual_pending: num(row.annual_pending),
      annual_remaining: remainingAnnual(row),
      sick_entitled: num(row.sick_entitled),
      sick_used_opening: num(row.sick_used_opening),
      sick_used_in_app: num(row.sick_used_in_app),
      sick_pending: num(row.sick_pending),
      sick_remaining: remainingSick(row),
      undertime_days_deducted: num(row.undertime_days_deducted),
      carried_undertime_hours: num(row.carried_undertime_hours),
      year: row.year,
    }))
    .sort((a, b) => {
      const dept = a.department.localeCompare(b.department);
      if (dept !== 0) return dept;
      return a.employee.localeCompare(b.employee);
    });
}

function fill(rgb: string) {
  return { patternType: 'solid' as const, fgColor: { rgb } };
}

function font(opts: { bold?: boolean; color?: string; sz?: number; italic?: boolean }) {
  return {
    name: 'Calibri',
    bold: Boolean(opts.bold),
    italic: Boolean(opts.italic),
    sz: opts.sz || 10,
    color: { rgb: opts.color || '0F172A' },
  };
}

function encodeCell(r: number, c: number) {
  return getXlsxLib().utils.encode_cell({ r, c });
}

/** Whole days as 14, half-days as 0.5 — never 14.00. */
export function excelDayFormat(value: number): string {
  return Number.isInteger(value) ? '0' : '0.##';
}

function setStyledCell(
  ws: Record<string, unknown>,
  r: number,
  c: number,
  value: string | number,
  style: Record<string, unknown>,
  z?: string,
) {
  const addr = encodeCell(r, c);
  const isNum = typeof value === 'number';
  const cell: Record<string, unknown> = {
    v: value,
    t: isNum ? 'n' : 's',
    s: style,
  };
  if (isNum && z) cell.z = z;
  ws[addr] = cell;
}

type LeaveQuotaGroup = (typeof LEAVE_QUOTA_COLUMNS)[number]['group'];

function groupMergeRanges(headerRow: number) {
  const merges: Array<{ s: { r: number; c: number }; e: { r: number; c: number } }> = [];
  let start = 0;
  let current: LeaveQuotaGroup | undefined = LEAVE_QUOTA_COLUMNS[0].group;
  for (let i = 1; i <= LEAVE_QUOTA_COLUMNS.length; i++) {
    const next = LEAVE_QUOTA_COLUMNS[i]?.group;
    if (next !== current) {
      if (i - 1 > start) {
        merges.push({ s: { r: headerRow, c: start }, e: { r: headerRow, c: i - 1 } });
      }
      start = i;
      current = next;
    }
  }
  return merges;
}

function cellValue(row: LeaveQuotaExportRow, key: (typeof LEAVE_QUOTA_COLUMNS)[number]['key']): string | number {
  const value = row[key];
  if (typeof value === 'number') return value;
  return excelSafeCell(value);
}

function notesSheetRows(year: number, goLive: string): (string | number)[][] {
  return [
    ['LEAVE QUOTAS — FIELD NOTES'],
    [`Leave year ${year}`, `Go-live ${goLive || '—'}`, `Generated ${new Date().toLocaleString()}`],
    [],
    ['Field', 'Meaning'],
    ['Opening taken', 'Days already used before the system go-live (HR baseline).'],
    ['In-app used', 'Approved in-app leave plus HR overrides that have no matching request.'],
    ['Pending', 'Requested days still awaiting approval. Counted against remaining.'],
    ['Remaining (annual)', 'Quota − opening taken − in-app used − undertime days − pending.'],
    ['Remaining (sick)', 'Quota − opening taken − in-app used − pending.'],
    ['Undertime days deducted', 'Full days taken from annual leave after 8 hours of cumulative undertime.'],
    ['Carried hours', 'Undertime hours still accumulating toward the next 8-hour (1 day) cut.'],
  ];
}

export function buildLeaveQuotaWorkbook(balances: LeaveBalance[]) {
  const rows = mapLeaveBalancesForExport(balances);
  const year = rows[0]?.year || new Date().getFullYear();
  const dateLabel = new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  const title = `LEAVE QUOTAS  ·  ${year}  ·  ${rows.length} ${rows.length === 1 ? 'employee' : 'employees'}  ·  ${dateLabel}`;
  const lastCol = LEAVE_QUOTA_COLUMNS.length - 1;

  const groupRow = LEAVE_QUOTA_COLUMNS.map((c) => c.group);
  const headerRow = LEAVE_QUOTA_COLUMNS.map((c) => c.header);
  const dataRows = rows.map((row) => LEAVE_QUOTA_COLUMNS.map((col) => cellValue(row, col.key)));

  const totals: (string | number)[] = LEAVE_QUOTA_COLUMNS.map((col) => {
    if (col.key === 'employee') return 'TOTAL';
    if (col.key === 'department') return `${rows.length} people`;
    if (!NUMBER_KEYS.has(col.key)) return '';
    return num(rows.reduce((sum, r) => sum + num(r[col.key]), 0));
  });

  const sheetData: (string | number)[][] = [
    [title, ...Array(lastCol).fill('')],
    groupRow,
    headerRow,
    ...dataRows,
    totals,
  ];

  const XLSX = getXlsxLib();
  const ws = XLSX.utils.aoa_to_sheet(sheetData);
  const titleRow = 0;
  const groupIdx = 1;
  const headerIdx = 2;
  const firstData = 3;
  const lastData = firstData + Math.max(rows.length, 0) - 1;
  const totalsIdx = lastData + 1;

  ws['!merges'] = [
    { s: { r: titleRow, c: 0 }, e: { r: titleRow, c: lastCol } },
    ...groupMergeRanges(groupIdx),
  ];
  ws['!rows'] = [
    { hpt: 28 },
    { hpt: 20 },
    { hpt: 22 },
    ...Array.from({ length: Math.max(rows.length, 1) }, () => ({ hpt: 18 })),
    { hpt: 20 },
  ];
  ws['!views'] = [{ state: 'frozen', ySplit: 3, topLeftCell: 'A4', activePane: 'bottomLeft' }];
  ws['!autofilter'] = {
    ref: XLSX.utils.encode_range({
      s: { r: headerIdx, c: 0 },
      e: { r: Math.max(lastData, headerIdx), c: lastCol },
    }),
  };
  ws['!cols'] = LEAVE_QUOTA_COLUMNS.map((col) => ({ wch: col.width }));

  for (let c = 0; c <= lastCol; c++) {
    const col = LEAVE_QUOTA_COLUMNS[c];
    const theme = GROUP_THEME[col.group] || GROUP_THEME.IDENTITY;
    setStyledCell(ws, titleRow, c, c === 0 ? title : '', {
      font: font({ bold: true, color: 'FFFFFF', sz: 14 }),
      fill: fill('0F172A'),
      alignment: { horizontal: 'left', vertical: 'center' },
    });
    setStyledCell(ws, groupIdx, c, groupRow[c], {
      font: font({ bold: true, color: 'FFFFFF', sz: 9 }),
      fill: fill(theme.bar),
      alignment: { horizontal: 'center', vertical: 'center' },
      border: BORDER,
    });
    setStyledCell(ws, headerIdx, c, headerRow[c], {
      font: font({ bold: true, color: theme.text, sz: 10 }),
      fill: fill(theme.header),
      alignment: { horizontal: 'center', vertical: 'center', wrapText: true },
      border: BORDER,
    });
  }

  rows.forEach((row, i) => {
    const r = firstData + i;
    const stripe = i % 2 === 0 ? 'F8FAFC' : 'FFFFFF';
    LEAVE_QUOTA_COLUMNS.forEach((col, c) => {
      const value = cellValue(row, col.key);
      const isRemaining = col.key === 'annual_remaining' || col.key === 'sick_remaining';
      const n = typeof value === 'number' ? value : 0;
      let color = '0F172A';
      let bold = false;
      if (isRemaining) {
        bold = true;
        if (n < 0) color = 'DC2626';
        else if (n === 0) color = '64748B';
        else color = '15803D';
      } else if (col.key === 'undertime_days_deducted' && n > 0) {
        color = 'C2410C';
        bold = true;
      }
      setStyledCell(
        ws,
        r,
        c,
        value,
        {
          font: font({ bold, color, sz: 10 }),
          fill: fill(stripe),
          border: BORDER,
          alignment: { horizontal: col.align, vertical: 'center' },
        },
        typeof value === 'number' ? excelDayFormat(value) : undefined,
      );
    });
  });

  LEAVE_QUOTA_COLUMNS.forEach((col, c) => {
    setStyledCell(
      ws,
      totalsIdx,
      c,
      totals[c],
      {
        font: font({ bold: true, color: '0F172A', sz: 10 }),
        fill: fill('E2E8F0'),
        border: BORDER,
        alignment: { horizontal: col.align, vertical: 'center' },
      },
      typeof totals[c] === 'number' ? excelDayFormat(totals[c]) : undefined,
    );
  });

  const goLive = balances.find((b) => b.go_live_date)?.go_live_date || '';
  const notesData = notesSheetRows(year, goLive);
  const notes = XLSX.utils.aoa_to_sheet(notesData);
  notes['!cols'] = [{ wch: 28 }, { wch: 88 }, { wch: 36 }];
  notes['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 1 } }];
  notes['!rows'] = [{ hpt: 24 }, { hpt: 18 }, { hpt: 10 }, { hpt: 20 }];
  setStyledCell(notes, 0, 0, notesData[0][0], {
    font: font({ bold: true, color: 'FFFFFF', sz: 12 }),
    fill: fill('0F172A'),
    alignment: { horizontal: 'left', vertical: 'center' },
  });
  setStyledCell(notes, 0, 1, '', {
    font: font({ bold: true, color: 'FFFFFF', sz: 12 }),
    fill: fill('0F172A'),
  });
  for (let c = 0; c < 2; c++) {
    setStyledCell(notes, 3, c, notesData[3][c], {
      font: font({ bold: true, color: '1E293B', sz: 10 }),
      fill: fill('E2E8F0'),
      border: BORDER,
    });
  }
  for (let r = 4; r < notesData.length; r++) {
    for (let c = 0; c < 2; c++) {
      setStyledCell(notes, r, c, notesData[r][c] ?? '', {
        font: font({ bold: c === 0, color: '0F172A', sz: 10 }),
        fill: fill(r % 2 === 0 ? 'F8FAFC' : 'FFFFFF'),
        border: BORDER,
        alignment: { vertical: 'center', wrapText: true },
      });
    }
  }

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, ws, 'Leave quotas');
  XLSX.utils.book_append_sheet(workbook, notes, 'Notes');

  const dateStr = new Date().toISOString().split('T')[0];
  const filename = `Leave_Quotas_${year}_${rows.length}_employees_${dateStr}.xlsx`;
  return { filename, sheetData, workbook, rows };
}

export async function exportLeaveQuotasToExcel(balances: LeaveBalance[]): Promise<{ filename: string; count: number }> {
  await loadXlsxLib();
  const { filename, workbook, rows } = buildLeaveQuotaWorkbook(balances);
  getXlsxLib().writeFile(workbook, filename);
  return { filename, count: rows.length };
}
