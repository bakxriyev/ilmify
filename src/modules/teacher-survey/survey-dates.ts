/**
 * When the monthly questionnaire about teachers runs. All dates are in the process time zone
 * (main.ts pins it to Asia/Tashkent).
 */

/** The days that repeat every month. Day 31 means "the last day", whatever the month's length. */
export interface Plan {
  start_day: number;
  start_time: string;
  end_day: number;
  end_time: string;
}

export interface Month {
  year: number;
  /** 1–12 */
  month: number;
}

/** A questionnaire that starts on the 1st–10th is about the month that has just ended. */
export const EARLY_DAYS = 10;
export const MAX_DAYS = 20;

export const ord = (m: Month) => m.year * 12 + m.month - 1;
export const monthAt = (n: number): Month => ({ year: Math.floor(n / 12), month: (n % 12) + 1 });

const lastDay = (y: number, m0: number) => new Date(y, m0 + 1, 0).getDate();

function at(y: number, m0: number, day: number, time: string): Date {
  const [h, mi] = time.split(':').map(Number);
  return new Date(y, m0, Math.min(day, lastDay(y, m0)), h, mi);
}

/** The questionnaire about month `m` under this plan. */
export function windowOf(p: Plan, m: Month): { start: Date; end: Date } {
  const m0 = p.start_day <= EARLY_DAYS ? m.month : m.month - 1;
  const start = at(m.year, m0, p.start_day, p.start_time);
  const over = p.end_day < p.start_day || (p.end_day === p.start_day && p.end_time <= p.start_time);
  const end = at(m.year, m0 + (over ? 1 : 0), p.end_day, p.end_time);
  // Days 29–31 fall together in a short month.
  while (end <= start) end.setDate(end.getDate() + 1);
  return { start, end };
}

/** Which month a questionnaire that starts at this moment is about. */
export function monthOf(start: Date): Month {
  const n = ord({ year: start.getFullYear(), month: start.getMonth() + 1 });
  return monthAt(start.getDate() <= EARLY_DAYS ? n - 1 : n);
}

const hm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

/** Turns this month's dates into the days for the months to come. */
export function planOf(start: Date, end: Date): Plan {
  const last = end.getDate() === lastDay(end.getFullYear(), end.getMonth());
  return { start_day: start.getDate(), start_time: hm(start), end_day: last ? 31 : end.getDate(), end_time: hm(end) };
}

/** 'YYYY-MM-DDTHH:mm' as typed by the admin, or null. */
export function parseLocal(v: unknown): Date | null {
  const x = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(String(v ?? ''));
  if (!x) return null;
  const [y, m, d, h, mi] = x.slice(1).map(Number);
  const t = new Date(y, m - 1, d, h, mi);
  return t.getMonth() === m - 1 && t.getDate() === d && h < 24 && mi < 60 ? t : null;
}

export const localText = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T${hm(d)}`;
