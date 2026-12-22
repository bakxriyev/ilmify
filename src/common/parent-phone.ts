/** A parent has up to two numbers; either one signs them in and finds them in the bot. */

/** SQL: the last nine digits of either number equal `:k`. `alias` is the parents table's alias. */
export const parentPhoneSql = (alias = '') => {
  const p = alias ? `${alias}.` : '';
  const nine = (col: string) => `RIGHT(regexp_replace(COALESCE(${p}${col}, ''), '\\D', '', 'g'), 9)`;
  return `:k IN (${nine('phone_number')}, ${nine('phone_number2')})`;
};

/** +998XXXXXXXXX for a full Uzbek number; anything else is kept as typed. */
export function normalizePhone(value: unknown): string {
  const raw = String(value ?? '').trim();
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 9) return `+998${digits}`;
  if (digits.length === 12 && digits.startsWith('998')) return `+${digits}`;
  return raw;
}
