import { describe, it, expect } from 'vitest';
import {
  computeEventShiftMorningDate,
  computeShiftWindow,
  isValidDateOnly,
  isValidTimezone,
  parseEventTimestamp,
} from '../server/time.js';

describe('time & shift window utilities', () => {
  it('validates calendar dates strictly', () => {
    expect(isValidDateOnly('2026-05-29')).toBe(true);
    expect(isValidDateOnly('2024-02-29')).toBe(true); // leap year
    expect(isValidDateOnly('2026-02-29')).toBe(false); // non-leap year
    expect(isValidDateOnly('2026-02-30')).toBe(false);
    expect(isValidDateOnly('2026-13-01')).toBe(false);
    expect(isValidDateOnly('29-05-2026')).toBe(false);
  });

  it('validates UTC offsets and IANA timezones', () => {
    expect(isValidTimezone('+08:00')).toBe(true);
    expect(isValidTimezone('-05:00')).toBe(true);
    expect(isValidTimezone('Z')).toBe(true);
    expect(isValidTimezone('Asia/Singapore')).toBe(true);
    expect(isValidTimezone('+25:00')).toBe(false);
    expect(isValidTimezone('Mars/Phobos')).toBe(false);
  });

  it('computes 07:00 shift cutoff accurately in hotel timezone and excludes later events', () => {
    const may29 = computeShiftWindow('2026-05-29', '+08:00');
    expect(may29.cutoffIso).toBe('2026-05-29T07:00:00+08:00');

    // evt_0017: 2026-05-29T04:50:00+08:00 -> tonight
    const evt17 = parseEventTimestamp('2026-05-29T04:50:00+08:00', '+08:00')!;
    expect(evt17).toBeLessThanOrEqual(may29.cutoffEpochMs);
    expect(evt17).toBeGreaterThan(may29.previousCutoffEpochMs);

    // evt_0014: 2026-05-30T00:45:00+08:00 -> strictly after May 29 cutoff
    const evt14 = parseEventTimestamp('2026-05-30T00:45:00+08:00', '+08:00')!;
    expect(evt14).toBeGreaterThan(may29.cutoffEpochMs);

    // evt_0024: 2026-05-26T23:25:00+08:00 -> earlier shift
    const evt24 = parseEventTimestamp('2026-05-26T23:25:00+08:00', '+08:00')!;
    expect(evt24).toBeLessThanOrEqual(may29.previousCutoffEpochMs);
  });

  it('rejects impossible timestamps', () => {
    expect(parseEventTimestamp('2026-02-30T01:00:00+08:00', '+08:00')).toBeNull();
    expect(parseEventTimestamp('2026-05-29T25:00:00+08:00', '+08:00')).toBeNull();
    expect(parseEventTimestamp('not-a-timestamp', '+08:00')).toBeNull();
    expect(parseEventTimestamp('2026-05-29T01:00:00+25:00', '+08:00')).toBeNull();
  });

  it('computes the shift morningDate ending at 07:00 local time for each event', () => {
    const beforeMidnight = parseEventTimestamp('2026-05-28T23:30:00+08:00', '+08:00')!;
    const earlyMorning = parseEventTimestamp('2026-05-29T06:59:00+08:00', '+08:00')!;
    const exactCutoff = parseEventTimestamp('2026-05-29T07:00:00+08:00', '+08:00')!;
    const afterCutoff = parseEventTimestamp('2026-05-29T07:00:01+08:00', '+08:00')!;

    expect(computeEventShiftMorningDate(beforeMidnight, '+08:00')).toBe('2026-05-29');
    expect(computeEventShiftMorningDate(earlyMorning, '+08:00')).toBe('2026-05-29');
    expect(computeEventShiftMorningDate(exactCutoff, '+08:00')).toBe('2026-05-29');
    expect(computeEventShiftMorningDate(afterCutoff, '+08:00')).toBe('2026-05-30');
  });
});
