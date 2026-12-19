import { describe, expect, it } from 'vitest';
import type { LeaveBalance } from '../types/attendance';
import {
  buildLeaveQuotaWorkbook,
  excelDayFormat,
  mapLeaveBalancesForExport,
  remainingAnnual,
  remainingSick,
} from './leaveQuotaExcel';

function balance(partial: Partial<LeaveBalance> & Pick<LeaveBalance, 'user_id'>): LeaveBalance {
  return {
    year: 2026,
    user_name: 'Alex Rivera',
    department: 'Content',
    annual_entitled: 14,
    sick_entitled: 8,
    annual_used_opening: 2,
    sick_used_opening: 1,
    annual_used_in_app: 1,
    sick_used_in_app: 0,
    annual_pending: 0,
    sick_pending: 0.5,
    annual_remaining: 11,
    sick_remaining: 6.5,
    undertime_days_deducted: 0,
    carried_undertime_hours: 0,
    go_live_date: '2026-08-21',
    ...partial,
  };
}

describe('leaveQuotaExcel', () => {
  it('matches the on-screen remaining formula including undertime and pending', () => {
    expect(
      remainingAnnual({
        annual_entitled: 14,
        annual_used_opening: 2,
        annual_used_in_app: 1,
        annual_pending: 1,
        undertime_days_deducted: 1,
      }),
    ).toBe(9);
    expect(
      remainingSick({
        sick_entitled: 8,
        sick_used_opening: 1,
        sick_used_in_app: 2,
        sick_pending: 0.5,
      }),
    ).toBe(4.5);
  });

  it('sorts by department then name and prefixes formula-like names', () => {
    const rows = mapLeaveBalancesForExport([
      balance({ user_id: 'b', user_name: '=CMD', department: 'Ops' }),
      balance({ user_id: 'a', user_name: 'Zara', department: 'Content' }),
      balance({ user_id: 'c', user_name: 'Alex', department: 'Content' }),
    ]);
    expect(rows.map((r) => r.employee)).toEqual(['Alex', 'Zara', '=CMD']);
    expect(rows[0].department).toBe('Content');
  });

  it('builds a grouped, titled sheet with a totals row and notes tab', () => {
    const { filename, sheetData, workbook, rows } = buildLeaveQuotaWorkbook([
      balance({ user_id: '1', user_name: 'Alex Rivera', department: 'Content', annual_used_in_app: 3 }),
      balance({
        user_id: '2',
        user_name: 'Sam Chen',
        department: 'Ops',
        annual_entitled: 14,
        annual_used_opening: 14,
        annual_used_in_app: 1,
        annual_pending: 0,
        undertime_days_deducted: 0,
      }),
    ]);

    expect(filename).toMatch(/^Leave_Quotas_2026_2_employees_/);
    expect(String(sheetData[0][0])).toContain('LEAVE QUOTAS');
    expect(sheetData[1][0]).toBe('IDENTITY');
    expect(sheetData[1][2]).toBe('ANNUAL');
    expect(sheetData[1][7]).toBe('SICK');
    expect(sheetData[2][0]).toBe('Employee');
    expect(sheetData[2][6]).toBe('Remaining');
    expect(rows).toHaveLength(2);
    expect(sheetData[3][0]).toBe('Alex Rivera');
    expect(sheetData[sheetData.length - 1][0]).toBe('TOTAL');
    expect(sheetData[sheetData.length - 1][1]).toBe('2 people');

    const quotas = workbook.Sheets['Leave quotas'];
    expect(quotas.A1.s.font.bold).toBe(true);
    expect(quotas.A1.s.fill.fgColor.rgb).toBe('0F172A');
    expect(quotas.C2.s.fill.fgColor.rgb).toBe('1D4ED8');
    expect(quotas.H2.s.fill.fgColor.rgb).toBe('0F766E');
    expect(quotas['!views'][0].ySplit).toBe(3);
    expect(workbook.SheetNames).toEqual(['Leave quotas', 'Notes']);
    expect(workbook.Sheets.Notes.A1.v).toContain('FIELD NOTES');

    const samRow = sheetData.find((r) => r[0] === 'Sam Chen')!;
    expect(samRow[6]).toBe(-1);

    expect(workbook.Sheets['Leave quotas'].G4.z).toBe('0');
  });

  it('formats whole days without trailing zeros and keeps half-days', () => {
    expect(excelDayFormat(14)).toBe('0');
    expect(excelDayFormat(-13)).toBe('0');
    expect(excelDayFormat(0.5)).toBe('0.##');
    expect(excelDayFormat(7.57)).toBe('0.##');
  });
});
