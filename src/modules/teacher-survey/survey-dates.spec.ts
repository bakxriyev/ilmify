import { localText, monthAt, monthOf, ord, parseLocal, planOf, windowOf } from './survey-dates';

const show = (p: any, year: number, month: number) => {
  const w = windowOf(p, { year, month });
  return `${localText(w.start)} ${localText(w.end)}`;
};
const plan = (start_day: number, end_day: number, start_time = '09:00', end_time = '23:59') => ({ start_day, start_time, end_day, end_time });

describe('survey dates', () => {
  it('runs at the end of the month it is about', () => {
    expect(show(plan(25, 31), 2026, 12)).toBe('2026-12-25T09:00 2026-12-31T23:59');
    expect(show(plan(25, 31), 2027, 2)).toBe('2027-02-25T09:00 2027-02-28T23:59');
  });
  it('crosses into the next month and year', () => {
    expect(show(plan(28, 3), 2026, 12)).toBe('2026-12-28T09:00 2027-01-03T23:59');
  });
  it('a start on the first days is about the month before', () => {
    expect(show(plan(1, 5), 2026, 12)).toBe('2027-01-01T09:00 2027-01-05T23:59');
    expect(monthOf(new Date(2027, 0, 10, 9))).toEqual({ year: 2026, month: 12 });
    expect(monthOf(new Date(2027, 0, 11, 9))).toEqual({ year: 2027, month: 1 });
  });
  it('never ends before it starts in a short month', () => {
    expect(show(plan(30, 31, '10:00', '09:00'), 2027, 2)).toBe('2027-02-28T10:00 2027-03-01T09:00');
  });
  it('the days taken from dates give the same dates back, and the windows never overlap', () => {
    for (let s = 0; s < 400; s++) {
      for (const len of [0.2, 1, 6, 13, 20]) {
        const start = new Date(2026, 0, 1 + s, 9);
        const end = new Date(start.getTime() + len * 86400000);
        const p = planOf(start, end);
        const m = monthOf(start);
        expect(localText(windowOf(p, m).start)).toBe(localText(start));
        expect(localText(windowOf(p, m).end)).toBe(localText(end));
        for (let k = 0; k < 13; k++) {
          const a = windowOf(p, monthAt(ord(m) + k));
          const b = windowOf(p, monthAt(ord(m) + k + 1));
          expect(a.end > a.start && b.start > a.end).toBe(true);
          expect(monthOf(a.start)).toEqual(monthAt(ord(m) + k));
        }
      }
    }
  });
  it('reads only real dates', () => {
    expect(localText(parseLocal('2026-12-25T09:00')!)).toBe('2026-12-25T09:00');
    for (const v of ['2026-02-30T09:00', '2026-12-25', 'x', null, '2026-13-01T00:00', '2026-12-25T25:00']) expect(parseLocal(v)).toBeNull();
  });
});
