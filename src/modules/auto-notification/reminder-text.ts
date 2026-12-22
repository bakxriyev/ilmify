// The reminder texts and their variables. The panel shows the same placeholders, so a preview there
// reads exactly like the message that is sent.

export type Stage = 'before' | 'due' | 'overdue';

export const DEFAULT_TEMPLATES: Record<Stage, string> = {
  before:
    '⏰ <b>Toʻlov eslatmasi</b>\n\nAssalomu alaykum!\n👤 <b>{toliq_ism}</b>\n🏫 {markaz} · {guruh}\n\n' +
    'Toʻlov muddati <b>{qachon}</b> ({muddat}).\n💰 Toʻlanadigan summa: <b>{summa} soʻm</b> ({oylar})\n\n' +
    '☎️ Savollar boʻlsa, administratorga murojaat qiling: {admin_tel}',
  due:
    '📅 <b>Bugun toʻlov kuni</b>\n\nAssalomu alaykum!\n👤 <b>{toliq_ism}</b>\n🏫 {markaz} · {guruh}\n\n' +
    '💰 Toʻlanadigan summa: <b>{summa} soʻm</b> ({oylar})\nIltimos, bugun toʻlovni amalga oshiring.\n\n' +
    '☎️ Administrator: {admin_tel}',
  overdue:
    '⚠️ <b>Toʻlov kechikmoqda</b>\n\nAssalomu alaykum!\n👤 <b>{toliq_ism}</b>\n🏫 {markaz} · {guruh}\n\n' +
    '💰 Qarzdorlik: <b>{summa} soʻm</b> ({oylar})\n⏳ Kechikkan: <b>{kun} kun</b> (muddat {muddat})\n\n' +
    'Iltimos, toʻlovni amalga oshiring yoki administratorga murojaat qiling.\n☎️ {admin_tel}',
};

/** The text every center got before this: replaced with the detailed one. */
export const OLD_DEFAULT = "Assalomu alaykum, {ism}! Sizning to'lovingiz muddati o'tgan. Iltimos, o'quv markaziga murojaat qiling.";

const esc = (s: string) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Fills the placeholders. The result is Telegram HTML: everything is escaped, only <b> and <i>
 * typed in the template stay as formatting.
 */
export function render(template: string, vars: Record<string, string>): string {
  const safe = esc(template).replace(/&lt;(\/?)([bi])&gt;/g, '<$1$2>');
  return safe.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? esc(vars[k]) : m)).slice(0, 4000);
}
