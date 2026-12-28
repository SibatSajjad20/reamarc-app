import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  formatNowHhMm,
  getServerNow,
  provisionalNetWorkMinutes,
  syncServerClockFromResponse,
  syncServerClockFromTimestamp,
} from './liveNetWorkHours';

describe('provisionalNetWorkMinutes', () => {
  it('clips early evening-shift clock-in to 14:00 on a normal day', () => {
    expect(
      provisionalNetWorkMinutes({
        checkIn: '11:23',
        checkOut: '14:41',
        shiftStart: '14:00',
        shiftEnd: '20:00',
        breakDurationMinutes: 0,
      })
    ).toBe(41);
  });

  it('counts from actual check-in on a relaxed day', () => {
    expect(
      provisionalNetWorkMinutes({
        checkIn: '11:23',
        checkOut: '14:41',
        shiftStart: '14:00',
        shiftEnd: '20:00',
        breakDurationMinutes: 0,
        countFromActualCheckIn: true,
      })
    ).toBe(3 * 60 + 18);
  });
});

  it('cricket Saturday afternoon shift: 12:00–16:21 is 4h21m when counting from check-in', () => {
    expect(
      provisionalNetWorkMinutes({
        checkIn: '12:00',
        checkOut: '16:21',
        shiftStart: '14:00',
        shiftEnd: '20:00',
        breakDurationMinutes: 0,
        countFromActualCheckIn: true,
      })
    ).toBe(4 * 60 + 21);
  });

  it('same session clamps to 14:00 without the relaxed flag', () => {
    expect(
      provisionalNetWorkMinutes({
        checkIn: '12:00',
        checkOut: '16:21',
        shiftStart: '14:00',
        shiftEnd: '20:00',
        breakDurationMinutes: 0,
      })
    ).toBe(2 * 60 + 21);
  });

  describe('server clock & PKT formatting (timezone/skew independence)', () => {
    afterEach(() => {
      vi.useRealTimers();
      syncServerClockFromTimestamp(Date.now());
    });

    it('formatNowHhMm formats a UTC instant in Asia/Karachi (PKT)', () => {
      // 12:24 UTC === 17:24 PKT
      expect(formatNowHhMm(new Date('2026-12-21T12:24:00Z'))).toBe('17:24');
    });

    it('uses server clock offset from Date header even when user OS clock is skewed', () => {
      vi.useFakeTimers();
      // Skewed local OS clock: 2026-12-21T04:44:00Z (nearly 8 hours behind real UTC)
      vi.setSystemTime(new Date('2026-12-21T04:44:00Z'));

      // Server Date header says it is 12:24 UTC (17:24 PKT)
      syncServerClockFromResponse({
        headers: new Headers({ Date: 'Mon, 21 Dec 2026 12:24:00 GMT' }),
      });

      const nowHhMm = formatNowHhMm(getServerNow());
      expect(nowHhMm).toBe('17:24');
      expect(
        provisionalNetWorkMinutes({
          checkIn: '17:17',
          checkOut: nowHhMm,
          shiftStart: '17:00',
          shiftEnd: '02:00',
          breakDurationMinutes: 60,
          isNightShift: true,
        })
      ).toBe(7);
    });
  });
