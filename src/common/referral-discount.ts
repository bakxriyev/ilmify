import { QueryTypes } from 'sequelize';

/**
 * Referral discounts: percent off a student's fee of one month, earned by bringing friends
 * (see modules/referrals). Several friends add up, never over 100%.
 * Keys: `${student_id}-${month}-${year}`.
 */
export async function referralDiscounts(
  db: { query: (sql: string, o: any) => Promise<any> },
  by: { month: number; year: number; center_id?: number } | { student_id: number },
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  try {
    const rows: any[] = await db.query(
      `SELECT student_id, month, year, LEAST(100, SUM(percent))::int AS pct FROM referral_discounts
        WHERE ${'student_id' in by ? 'student_id = :student_id' : `month = :month AND year = :year ${by.center_id ? 'AND center_id = :center_id' : ''}`}
        GROUP BY student_id, month, year`,
      { replacements: by, type: QueryTypes.SELECT },
    );
    for (const r of rows) out.set(`${r.student_id}-${r.month}-${r.year}`, Number(r.pct) || 0);
  } catch {
    /* the table is created on start-up; until then there are no discounts */
  }
  return out;
}

/** The price after `pct` percent off, in whole so'm. */
export const discounted = (price: number, pct?: number) => (pct ? Math.round(price * (1 - Math.min(100, pct) / 100)) : price);

export const discountNote = (pct: number) => `Referal skidkasi −${pct}%`;
