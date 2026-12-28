const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const OFFSET_TZ_RE = /^(Z|([+-])(\d{2}):(\d{2}))$/;
const ISO_DATETIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2}):(\d{2}))?$/;

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

export function isValidDateOnly(value: string): boolean {
  const match = DATE_ONLY_RE.exec(value);
  if (!match) return false;
  return isValidCalendarDate(Number(match[1]), Number(match[2]), Number(match[3]));
}

export function parseOffsetMinutes(tz: string): number | null {
  const match = OFFSET_TZ_RE.exec(tz);
  if (!match) return null;
  if (match[1] === 'Z') return 0;
  const sign = match[2] === '+' ? 1 : -1;
  const hours = Number(match[3]);
  const minutes = Number(match[4]);
  if (minutes > 59) return null;
  const total = sign * (hours * 60 + minutes);
  if (total < -12 * 60 || total > 14 * 60) return null;
  return total;
}

export function isValidTimezone(tz: string): boolean {
  if (!tz || typeof tz !== 'string') return false;
  if (parseOffsetMinutes(tz) !== null) return true;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function getIanaOffsetMinutesAt(utcEpochMs: number, timeZone: string): number {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = Object.fromEntries(
    dtf.formatToParts(new Date(utcEpochMs)).map((p) => [p.type, p.value])
  );
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second)
  );
  return Math.round((asUtc - utcEpochMs) / 60000);
}

/**
 * Convert a local wall-clock date/time in `timezone` (fixed offset or IANA) to UTC epoch ms.
 */
export function localDateTimeToEpochMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  timezone: string
): number {
  const fixedOffset = parseOffsetMinutes(timezone);
  const utcWall = Date.UTC(year, month - 1, day, hour, minute, second);
  if (fixedOffset !== null) {
    return utcWall - fixedOffset * 60000;
  }
  // Iterative resolution handles DST transitions accurately for IANA zones.
  const guessOffset = getIanaOffsetMinutesAt(utcWall, timezone);
  const firstPass = utcWall - guessOffset * 60000;
  const refinedOffset = getIanaOffsetMinutesAt(firstPass, timezone);
  return utcWall - refinedOffset * 60000;
}

export function formatOffset(offsetMinutes: number): string {
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  const hh = String(Math.floor(abs / 60)).padStart(2, '0');
  const mm = String(abs % 60).padStart(2, '0');
  return `${sign}${hh}:${mm}`;
}

/**
 * Parse an ISO-8601 timestamp strictly. Rejects impossible calendar dates/times or bad offsets.
 * If timezone offset is omitted, interprets wall-clock time in `fallbackTimezone`.
 */
export function parseEventTimestamp(
  timestamp: string,
  fallbackTimezone: string
): number | null {
  const match = ISO_DATETIME_RE.exec(timestamp);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const fracStr = match[7];
  const tzPart = match[8];

  if (!isValidCalendarDate(year, month, day)) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;

  const ms = fracStr ? Number(fracStr.slice(0, 3).padEnd(3, '0')) : 0;

  if (tzPart) {
    const offset = parseOffsetMinutes(tzPart);
    if (offset === null) return null;
    return Date.UTC(year, month - 1, day, hour, minute, second, ms) - offset * 60000;
  }

  return localDateTimeToEpochMs(year, month, day, hour, minute, second, fallbackTimezone) + ms;
}

export function subtractDaysFromDateOnly(dateOnly: string, days: number): string {
  const match = DATE_ONLY_RE.exec(dateOnly);
  if (!match) throw new Error(`Invalid date: ${dateOnly}`);
  const d = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) - days));
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function addDaysToDateOnly(dateOnly: string, days: number): string {
  return subtractDaysFromDateOnly(dateOnly, -days);
}

/**
 * Determine which shift's `morningDate` (ending at 07:00 local hotel time) an epoch timestamp belongs to.
 * Example (timezone +08:00):
 * - 2026-05-28T23:30:00+08:00 -> "2026-05-29"
 * - 2026-05-29T06:59:59+08:00 -> "2026-05-29"
 * - 2026-05-29T07:00:00+08:00 -> "2026-05-29"
 * - 2026-05-29T07:00:01+08:00 -> "2026-05-30"
 */
export function computeEventShiftMorningDate(
  epochMs: number,
  timezone: string
): string {
  const fixedOffset = parseOffsetMinutes(timezone);
  const offsetMinutes =
    fixedOffset !== null
      ? fixedOffset
      : getIanaOffsetMinutesAt(epochMs, timezone);

  const localMs = epochMs + offsetMinutes * 60000;
  const local = new Date(localMs);
  const y = local.getUTCFullYear();
  const m = String(local.getUTCMonth() + 1).padStart(2, '0');
  const d = String(local.getUTCDate()).padStart(2, '0');
  const localDateOnly = `${y}-${m}-${d}`;

  const hour = local.getUTCHours();
  const minute = local.getUTCMinutes();
  const second = local.getUTCSeconds();
  const ms = local.getUTCMilliseconds();

  const isAfter0700 =
    hour > 7 || (hour === 7 && (minute > 0 || second > 0 || ms > 0));

  return isAfter0700 ? addDaysToDateOnly(localDateOnly, 1) : localDateOnly;
}

export interface ShiftWindow {
  morningDate: string;
  previousMorningDate: string;
  cutoffEpochMs: number;
  previousCutoffEpochMs: number;
  cutoffIso: string;
}

/**
 * The requested morning ends the shift at 07:00 in the hotel's timezone.
 * "Tonight" covers everything since the previous morning's 07:00 handover up to this morning's 07:00.
 */
export function computeShiftWindow(morningDate: string, timezone: string): ShiftWindow {
  const match = DATE_ONLY_RE.exec(morningDate);
  if (!match) throw new Error(`Invalid morningDate: ${morningDate}`);

  const prevDate = subtractDaysFromDateOnly(morningDate, 1);
  const prevMatch = DATE_ONLY_RE.exec(prevDate)!;

  const cutoffEpochMs = localDateTimeToEpochMs(
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
    7,
    0,
    0,
    timezone
  );

  const previousCutoffEpochMs = localDateTimeToEpochMs(
    Number(prevMatch[1]),
    Number(prevMatch[2]),
    Number(prevMatch[3]),
    7,
    0,
    0,
    timezone
  );

  const fixed = parseOffsetMinutes(timezone);
  const offsetStr =
    fixed !== null
      ? formatOffset(fixed)
      : formatOffset(getIanaOffsetMinutesAt(cutoffEpochMs, timezone));

  return {
    morningDate,
    previousMorningDate: prevDate,
    cutoffEpochMs,
    previousCutoffEpochMs,
    cutoffIso: `${morningDate}T07:00:00${offsetStr}`,
  };
}
