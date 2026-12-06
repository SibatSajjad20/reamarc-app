import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { getXlsxLib, getXlsxReaderLib, loadXlsxLib, loadXlsxReaderLib } from './dailyLogExcelExport';
import { parseSpreadsheetBuffer } from './contentCalendarImport';
import { parseTaskWorkbook } from './taskExcel';

function taskWorkbook(): ArrayBuffer {
  const ws = XLSX.utils.aoa_to_sheet([
    ['IDENTITY', 'IDENTITY'],
    ['Task ID', 'Task Name'],
    ['T-0001', 'Safe reader task'],
  ]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Tasks');
  return XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
}

function calendarWorkbook(): ArrayBuffer {
  const ws = XLSX.utils.aoa_to_sheet([
    ['DEFINITION', 'DEFINITION'],
    ['Serial', 'Record ID'],
    ['CZB-018', 'cc_keep'],
  ]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Production & Approval');
  return XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
}

describe('xlsx reader library (safe import parser)', () => {
  it('loads official SheetJS xlsx 0.20.3, not the xlsx-js-style 0.18.5 bundle', async () => {
    const reader = await loadXlsxReaderLib();
    const exporter = await loadXlsxLib();
    expect(reader.version).toBe('0.20.3');
    expect(getXlsxReaderLib().version).toBe('0.20.3');
    expect(exporter).not.toBe(reader);
    expect(exporter.version).toBe('0.18.5');
  });

  it('parses uploads with the 0.20.3 reader and never calls xlsx-js-style.read', async () => {
    await loadXlsxReaderLib();
    await loadXlsxLib();
    const exporter = getXlsxLib();
    const originalRead = exporter.read;
    let usedExporterRead = 0;
    exporter.read = ((...args: unknown[]) => {
      usedExporterRead += 1;
      return (originalRead as (...a: unknown[]) => unknown).apply(exporter, args);
    }) as typeof exporter.read;
    try {
      const tasks = parseTaskWorkbook(taskWorkbook());
      expect(tasks).toHaveLength(1);
      expect(tasks[0].title).toBe('Safe reader task');
      const sheet = parseSpreadsheetBuffer(calendarWorkbook());
      expect(sheet.rows.length).toBeGreaterThanOrEqual(1);
      expect(usedExporterRead).toBe(0);
      expect(getXlsxReaderLib().version).toBe('0.20.3');
    } finally {
      exporter.read = originalRead;
    }
  });
});
