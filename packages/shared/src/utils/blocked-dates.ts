/** System setting key holding the admin-managed list of blocked booking days. */
export const BLOCKED_BOOKING_DATES_KEY = 'blocked_booking_dates';

/** System setting key holding the admin-managed list of blocked booking time slots. */
export const BLOCKED_BOOKING_SLOTS_KEY = 'blocked_booking_slots';

/** Time zone the business operates in; blocked days and slots are evaluated in this zone. */
export const BUSINESS_TIME_ZONE = 'Europe/London';

export interface BlockedBookingDate {
  /** Calendar day in YYYY-MM-DD format (business time zone). */
  date: string;
  /** Optional admin note, e.g. "Staff holiday". */
  reason?: string;
}

export interface BlockedBookingSlot {
  /** Calendar day in YYYY-MM-DD format (business time zone). */
  date: string;
  /** Time slot key from `booking_time_slots` (e.g. "morning"). */
  slotKey: string;
  /** Hour of day 0..23 in the business time zone. */
  hour: number;
  /** Optional admin note, e.g. "Van maintenance". */
  reason?: string;
}

const DATE_KEY_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export function isValidDateKey(value: unknown): value is string {
  return typeof value === 'string' && DATE_KEY_REGEX.test(value);
}

export function isValidSlotHour(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= 23
  );
}

/**
 * Parse the raw `blocked_booking_dates` setting value. Tolerates a missing or
 * malformed value (returns []) and plain string entries. Result is de-duplicated
 * and sorted ascending by date.
 */
export function parseBlockedBookingDates(
  raw: string | null | undefined,
): BlockedBookingDate[] {
  if (!raw || !raw.trim()) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const byDate = new Map<string, BlockedBookingDate>();
  for (const entry of parsed) {
    if (isValidDateKey(entry)) {
      byDate.set(entry, { date: entry });
    } else if (
      entry &&
      typeof entry === 'object' &&
      isValidDateKey((entry as BlockedBookingDate).date)
    ) {
      const { date, reason } = entry as BlockedBookingDate;
      const trimmed = typeof reason === 'string' ? reason.trim() : '';
      byDate.set(date, trimmed ? { date, reason: trimmed } : { date });
    }
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** Serialise a blocked-dates list for storage (omits empty reasons). */
export function serializeBlockedBookingDates(
  list: BlockedBookingDate[],
): string {
  return JSON.stringify(
    parseBlockedBookingDates(JSON.stringify(list)),
  );
}

/**
 * Parse the raw `blocked_booking_slots` setting value. Tolerates missing or
 * malformed values (returns []). De-duplicates by (date, hour) and sorts ascending.
 */
export function parseBlockedBookingSlots(
  raw: string | null | undefined,
): BlockedBookingSlot[] {
  if (!raw || !raw.trim()) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const byDateHour = new Map<string, BlockedBookingSlot>();
  for (const entry of parsed) {
    if (!entry || typeof entry !== 'object') continue;
    const candidate = entry as Partial<BlockedBookingSlot>;
    if (!isValidDateKey(candidate.date)) continue;
    if (!isValidSlotHour(candidate.hour)) continue;
    const slotKey =
      typeof candidate.slotKey === 'string' && candidate.slotKey.trim()
        ? candidate.slotKey.trim()
        : `hour_${candidate.hour}`;
    const trimmed =
      typeof candidate.reason === 'string' ? candidate.reason.trim() : '';
    const dedupeKey = `${candidate.date}|${candidate.hour}`;
    byDateHour.set(
      dedupeKey,
      trimmed
        ? { date: candidate.date, slotKey, hour: candidate.hour, reason: trimmed }
        : { date: candidate.date, slotKey, hour: candidate.hour },
    );
  }

  return [...byDateHour.values()].sort((a, b) =>
    a.date !== b.date ? a.date.localeCompare(b.date) : a.hour - b.hour,
  );
}

/** Serialise a blocked-slots list for storage (omits empty reasons). */
export function serializeBlockedBookingSlots(
  list: BlockedBookingSlot[],
): string {
  return JSON.stringify(
    parseBlockedBookingSlots(JSON.stringify(list)),
  );
}

/** Convert an instant to its YYYY-MM-DD calendar day in the business time zone. */
export function toBusinessDateKey(date: Date): string {
  // en-CA formats as YYYY-MM-DD
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: BUSINESS_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

/** Convert an instant to its 0..23 hour in the business time zone. */
export function toBusinessHour(date: Date): number {
  const formatted = new Intl.DateTimeFormat('en-GB', {
    timeZone: BUSINESS_TIME_ZONE,
    hour: '2-digit',
    hour12: false,
  }).format(date);
  const parsed = Number(formatted);
  return Number.isNaN(parsed) ? date.getUTCHours() : parsed % 24;
}

export function findBlockedDate(
  dateKey: string,
  list: BlockedBookingDate[],
): BlockedBookingDate | undefined {
  return list.find((b) => b.date === dateKey);
}

export function findBlockedSlot(
  dateKey: string,
  hour: number,
  list: BlockedBookingSlot[],
  slotKey?: string,
): BlockedBookingSlot | undefined {
  return list.find(
    (s) =>
      s.date === dateKey &&
      (s.hour === hour || (slotKey !== undefined && s.slotKey === slotKey)),
  );
}
