/** Format milliseconds as `HH:MM:SS.mmm` (OFS chapter format). */
export function formatTimestamp(ms: number): string {
  const total = Math.max(0, Math.round(ms));
  const h = Math.floor(total / 3_600_000);
  const m = Math.floor((total % 3_600_000) / 60_000);
  const s = Math.floor((total % 60_000) / 1000);
  const milli = total % 1000;
  return `${pad(h, 2)}:${pad(m, 2)}:${pad(s, 2)}.${pad(milli, 3)}`;
}

/**
 * Parse `HH:MM:SS.mmm`, `MM:SS(.mmm)`, `SS(.mmm)` or a plain number of milliseconds.
 * Returns NaN for unparseable input.
 */
export function parseTimestamp(value: string | number): number {
  if (typeof value === 'number') return value;
  const trimmed = value.trim();
  if (!/^\d+(:\d+){0,2}(\.\d+)?$/.test(trimmed)) return Number.NaN;
  const parts = trimmed.split(':');
  let seconds = 0;
  for (const part of parts) seconds = seconds * 60 + Number(part);
  return Math.round(seconds * 1000);
}

/** Human friendly short duration, e.g. `1:02.500` or `12.000`. */
export function formatShort(ms: number): string {
  const sign = ms < 0 ? '-' : '';
  const t = Math.abs(Math.round(ms));
  const m = Math.floor(t / 60_000);
  const s = Math.floor((t % 60_000) / 1000);
  const milli = t % 1000;
  return m > 0 ? `${sign}${m}:${pad(s, 2)}.${pad(milli, 3)}` : `${sign}${s}.${pad(milli, 3)}`;
}

function pad(n: number, len: number): string {
  return String(n).padStart(len, '0');
}
