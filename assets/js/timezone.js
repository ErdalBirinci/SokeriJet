/**
 * Time zone engine built on Intl.DateTimeFormat only.
 * No fixed offset tables, no third-party library: every offset is derived from
 * the browser's own IANA database, so daylight saving transitions are honoured.
 */

const FORMATTERS = new Map();
const OFFSET_CACHE = new Map();
const OFFSET_CACHE_LIMIT = 20000;

function formatterFor(timeZone) {
  let formatter = FORMATTERS.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });
    FORMATTERS.set(timeZone, formatter);
  }
  return formatter;
}

/** Offset of an IANA zone at a given instant, in minutes east of UTC. */
export function getOffsetMinutes(timeZone, instant) {
  const date = instant instanceof Date ? instant : new Date(instant);
  const ms = date.getTime();
  if (!Number.isFinite(ms)) return 0;
  // A plan asks for the same handful of instants many times (departure,
  // arrival, each dose in both zones). Cache the answer, never the rule.
  const cacheKey = `${timeZone}|${ms}`;
  const cached = OFFSET_CACHE.get(cacheKey);
  if (cached !== undefined) return cached;
  const wholeSecond = Math.floor(ms / 1000) * 1000;
  const values = {};
  for (const part of formatterFor(timeZone).formatToParts(new Date(wholeSecond))) {
    if (part.type !== 'literal') values[part.type] = part.value;
  }
  const asUtc = Date.UTC(
    Number(values.year),
    Number(values.month) - 1,
    Number(values.day),
    Number(values.hour) % 24,
    Number(values.minute),
    Number(values.second)
  );
  const offset = Math.round((asUtc - wholeSecond) / 60000);
  if (OFFSET_CACHE.size >= OFFSET_CACHE_LIMIT) OFFSET_CACHE.clear();
  OFFSET_CACHE.set(cacheKey, offset);
  return offset;
}

/**
 * Convert a wall clock reading in a zone to a UTC instant.
 * Two passes: the first guess may sit on the wrong side of a DST transition.
 */
export function zonedTimeToUtc(timeZone, { year, month, day, hour = 0, minute = 0 }) {
  const guess = Date.UTC(year, month - 1, day, hour, minute, 0);
  const firstOffset = getOffsetMinutes(timeZone, new Date(guess));
  let timestamp = guess - firstOffset * 60000;
  const secondOffset = getOffsetMinutes(timeZone, new Date(timestamp));
  if (secondOffset !== firstOffset) {
    timestamp = guess - secondOffset * 60000;
  }
  return new Date(timestamp);
}

/** Offset in minutes, applied to an instant to read a wall clock. */
export function shifted(instant, offsetMinutes) {
  return new Date((instant instanceof Date ? instant.getTime() : instant) + offsetMinutes * 60000);
}

export function clockParts(instant, offsetMinutes) {
  const d = shifted(instant, offsetMinutes);
  return { hour: d.getUTCHours(), minute: d.getUTCMinutes(), totalMinutes: d.getUTCHours() * 60 + d.getUTCMinutes() };
}

export function clockString(instant, offsetMinutes) {
  const { hour, minute } = clockParts(instant, offsetMinutes);
  return `${pad(hour)}:${pad(minute)}`;
}

export function dateKey(instant, offsetMinutes) {
  const d = shifted(instant, offsetMinutes);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

export function pad(value) {
  return String(value).padStart(2, '0');
}

export function parseTime(value) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value || '').trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return { hour, minute, totalMinutes: hour * 60 + minute };
}

export function parseDateKey(key) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key || '').trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return { year, month, day };
}

export function addDaysToKey(key, days) {
  const parts = parseDateKey(key);
  if (!parts) return key;
  const d = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
  d.setUTCDate(d.getUTCDate() + days);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

export function daysBetweenKeys(fromKey, toKey) {
  const a = parseDateKey(fromKey);
  const b = parseDateKey(toKey);
  if (!a || !b) return 0;
  const start = Date.UTC(a.year, a.month - 1, a.day);
  const end = Date.UTC(b.year, b.month - 1, b.day);
  return Math.round((end - start) / 86400000);
}

/** Instant of a wall clock reading on a date key, using a supplied offset. */
export function instantFromKeyAndOffset(key, hour, minute, offsetMinutes) {
  const parts = parseDateKey(key);
  if (!parts) return new Date(NaN);
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day, hour, minute) - offsetMinutes * 60000);
}

export function formatOffset(minutes) {
  const sign = minutes < 0 ? '-' : '+';
  const abs = Math.abs(minutes);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return `UTC${sign}${pad(h)}:${pad(m)}`;
}

export function formatShift(minutes) {
  const sign = minutes < 0 ? '\u2212' : '+';
  const abs = Math.abs(minutes);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  if (m === 0) return `${sign}${h}h`;
  return `${sign}${h}h ${pad(m)}m`;
}

export function formatDuration(minutes) {
  const total = Math.max(0, Math.round(minutes));
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${pad(m)}m`;
}

const DATE_LABEL = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric'
});

const SHORT_DATE_LABEL = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  weekday: 'short',
  day: 'numeric',
  month: 'short'
});

const LONG_DATE_LABEL = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  weekday: 'long',
  day: 'numeric',
  month: 'long'
});

function keyToUtcDate(key) {
  const parts = parseDateKey(key);
  if (!parts) return new Date(NaN);
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day, 12, 0, 0));
}

export function formatDateKey(key, style = 'full') {
  const date = keyToUtcDate(key);
  if (style === 'short') return SHORT_DATE_LABEL.format(date);
  if (style === 'long') return LONG_DATE_LABEL.format(date);
  return DATE_LABEL.format(date);
}

export function formatInstant(instant, offsetMinutes) {
  return `${formatDateKey(dateKey(instant, offsetMinutes), 'short')} \u00b7 ${clockString(instant, offsetMinutes)}`;
}
