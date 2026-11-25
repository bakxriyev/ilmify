/**
 * Calendar-day boundaries in the process time zone (main.ts pins it to Asia/Tashkent).
 * Use these instead of `toISOString().split('T')[0]`, which gives the UTC day and puts
 * payments made between 00:00 and 05:00 Tashkent time on the previous day.
 */
export function dayRange(day?: string | Date): { start: Date; end: Date } {
  let y: number, m: number, d: number;
  if (typeof day === 'string' && /^\d{4}-\d{2}-\d{2}/.test(day)) {
    [y, m, d] = day.slice(0, 10).split('-').map(Number);
    m -= 1;
  } else {
    const t = day instanceof Date ? day : new Date();
    y = t.getFullYear(); m = t.getMonth(); d = t.getDate();
  }
  return { start: new Date(y, m, d), end: new Date(y, m, d + 1) };
}

/** YYYY-MM-DD of a moment in the process time zone. */
export function localDateStr(t: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}`;
}
