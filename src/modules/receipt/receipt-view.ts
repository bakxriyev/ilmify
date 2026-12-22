import { existsSync, readFileSync } from 'fs';
import { basename, join } from 'path';
import { QueryTypes, Sequelize } from 'sequelize';
import { MiniPdf } from '../../common/mini-pdf';

/*
 * The one receipt of the system. It is laid out here as a list of blocks; the panel draws the
 * blocks in HTML (screen and print) and the bot draws the same blocks into a PDF, so a change in
 * "Chek maʼlumotlari" shows up everywhere at once.
 */
export type ReceiptBlock =
  | { t: 'logo'; src: string }
  | { t: 'initial'; text: string }
  | { t: 'title' | 'sub' | 'heading' | 'thanks' | 'note' | 'text' | 'stamp'; text: string }
  | { t: 'rule'; heavy?: boolean }
  | { t: 'row' | 'total'; l: string; r: string };

export interface ReceiptView {
  number: string;
  width: number;
  fontSize: number;
  cancelled: boolean;
  blocks: ReceiptBlock[];
  student: string;
  student_id: number;
  center_id: number;
  amount: number;
  month: number;
  year: number;
}

export const MONTHS = ['Yanvar', 'Fevral', 'Mart', 'Aprel', 'May', 'Iyun', 'Iyul', 'Avgust', 'Sentabr', 'Oktabr', 'Noyabr', 'Dekabr'];
const TYPES: Record<string, string> = { naqt: 'Naqd', karta: 'Karta', click: 'Click', payme: 'Payme', uzum: 'Uzum', paynet: 'Paynet', yarim_naqt_yarim_karta: 'Naqd + karta' };

export const receiptNo = (paymentId: number) => `CH-${String(paymentId).padStart(6, '0')}`;
const money = (n: number) => `${String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} so'm`;

const q = <T = any>(db: Sequelize, sql: string, replacements: any) =>
  db.query(sql, { replacements, type: QueryTypes.SELECT }) as Promise<T[]>;

/** The logo chosen for receipts, else the center's own; as a data URL so both renderers can use it. */
function logoOf(chosen?: string | null, centerLogo?: string | null) {
  if (chosen && chosen.startsWith('data:image/')) return chosen;
  if (!centerLogo) return null;
  const file = join(process.cwd(), 'uploads', 'centers', basename(centerLogo));
  if (!existsSync(file)) return null;
  const ext = file.split('.').pop()!.toLowerCase();
  const type = ext === 'jpg' ? 'jpeg' : ext === 'svg' ? 'svg+xml' : ext;
  return `data:image/${type};base64,${readFileSync(file).toString('base64')}`;
}

interface Details {
  academy?: any;
  center?: { name?: string; logo?: string | null };
  number: string;
  at: string;
  student: { name: string; phone?: string; password?: string };
  items: Array<{ group: string; month: number; year: number; amount: number }>;
  type: string;
  cash?: number;
  card?: number;
  admin?: string;
  cancelled?: { at: string; by?: string; reason?: string } | null;
}

function layout(d: Details): ReceiptBlock[] {
  const a = d.academy || {};
  const out: ReceiptBlock[] = [];
  const add = (b: ReceiptBlock) => out.push(b);
  const row = (l: string, r?: string | null) => r && add({ t: 'row', l, r });
  const total = d.items.reduce((s, i) => s + i.amount, 0);
  const title = String(a.academy_name || d.center?.name || 'Oʻquv markaz');
  const logo = logoOf(a.logo, d.center?.logo);

  add(logo ? { t: 'logo', src: logo } : { t: 'initial', text: title.trim().charAt(0).toUpperCase() });
  add({ t: 'title', text: title });
  if (a.receipt_header) add({ t: 'sub', text: a.receipt_header });
  add({ t: 'rule', heavy: true });
  if (d.cancelled) {
    add({ t: 'stamp', text: 'BEKOR QILINGAN' });
    add({ t: 'text', text: [d.cancelled.at, d.cancelled.by].filter(Boolean).join(' · ') });
    if (d.cancelled.reason) add({ t: 'text', text: `Sabab: ${d.cancelled.reason}` });
    add({ t: 'rule' });
  }
  row('Chek №:', d.number);
  row('Sana:', d.at);
  add({ t: 'rule' });
  row("O'quvchi:", d.student.name);
  row('Telefon:', d.student.phone);
  row('Parol:', d.student.password);
  const single = d.items.length === 1 ? d.items[0] : null;
  if (single) {
    row('Guruh:', single.group);
    row("To'lov oyi:", `${MONTHS[single.month - 1] || single.month} ${single.year}`);
  }
  row("To'lov turi:", d.type);
  row('Admin:', d.admin);
  add({ t: 'rule' });
  if (!single) {
    add({ t: 'heading', text: "To'lov tafsilotlari" });
    for (const i of d.items) row(`${i.group || 'Guruh'} / ${MONTHS[i.month - 1] || i.month} ${i.year}`, money(i.amount));
  } else {
    row('Summa:', money(total));
  }
  if (d.cash || d.card) {
    row('Naqd:', money(d.cash || 0));
    row('Karta:', money(d.card || 0));
  }
  add({ t: 'rule', heavy: true });
  add({ t: 'total', l: 'JAMI SUMMA:', r: money(total) });
  if (a.receipt_note) {
    add({ t: 'rule' });
    add({ t: 'note', text: a.receipt_note });
  }
  add({ t: 'rule' });
  add({ t: 'thanks', text: a.receipt_thank_you_text || 'Rahmat!' });
  const phones = [a.phone1, a.phone2, a.phone3].filter(Boolean).join(', ');
  for (const text of [
    a.footer_text,
    a.address,
    phones && `Tel: ${phones}`,
    a.email && `Email: ${a.email}`,
    a.working_hours && `Ish vaqti: ${a.working_hours}`,
    a.telegram_bot_link && `Telegram: ${a.telegram_bot_link}`,
    a.instagram && `Instagram: ${a.instagram}`,
    a.website && `Sayt: ${String(a.website).replace(/^https?:\/\//, '').replace(/\/$/, '')}`,
    a.receipt_footer,
  ]) {
    if (text) add({ t: 'text', text: String(text) });
  }
  return out;
}

const size = (a: any) => ({
  width: Math.min(600, Math.max(200, Number(a?.receipt_width) || 320)),
  fontSize: Math.min(24, Math.max(8, Number(a?.receipt_font_size) || 13)),
});

async function settingsOf(db: Sequelize, centerId: number) {
  const [academy] = await q(db, 'SELECT * FROM academy_settings WHERE center_id = :c LIMIT 1', { c: centerId });
  const [center] = await q(db, 'SELECT name, logo FROM education_centers WHERE id = :c', { c: centerId });
  return { academy, center };
}

/** Sample receipt for the settings screen: the typed (not yet saved) values over made-up payment data. */
export async function previewReceipt(db: Sequelize, centerId: number, typed: any): Promise<ReceiptView> {
  const { academy, center } = await settingsOf(db, centerId);
  const a = { ...(academy || {}), ...(typed || {}) };
  const now = new Date();
  const amount = 400000;
  const blocks = layout({
    academy: a,
    center,
    number: receiptNo(1),
    at: now.toLocaleString('ru-RU', { timeZone: 'Asia/Tashkent', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).replace(',', ''),
    student: { name: 'Aliyev Vali', phone: '+998901234567', password: '12345' },
    items: [{ group: 'Frontend N3', month: now.getMonth() + 1, year: now.getFullYear(), amount }],
    type: 'Naqd',
    admin: 'Administrator',
  });
  return { number: receiptNo(1), ...size(a), cancelled: false, blocks, student: 'Aliyev Vali', student_id: 0, center_id: centerId, amount, month: now.getMonth() + 1, year: now.getFullYear() };
}

/**
 * The receipt of one payment, or of several taken together (one student). `centerId` / `branchId`
 * limit what may be opened. Null when there is nothing to show.
 */
export async function buildReceipt(db: Sequelize, paymentIds: number[], centerId?: number | null, branchId?: number | null): Promise<ReceiptView | null> {
  const ids = paymentIds.filter((n) => Number.isInteger(n) && n > 0).slice(0, 60);
  if (!ids.length) return null;
  const rows = await q(
    db,
    `SELECT p.id, p.student_id, p.group_id, p.center_id, p.amount, p.month, p.year, p.status, p.payment_type, p.cash_amount, p.card_amount,
            p.cancel_reason, p.cancelled_by,
            to_char(COALESCE(p.paid_at, p.created_at) AT TIME ZONE 'Asia/Tashkent', 'DD.MM.YYYY HH24:MI') AS at,
            to_char(p.cancelled_at AT TIME ZONE 'Asia/Tashkent', 'DD.MM.YYYY HH24:MI') AS cancelled,
            s.first_name, s.last_name, s.phone_number, s.password, g.name AS group_name,
            ad.full_name AS admin_name,
            (SELECT r.receipt_number FROM receipts r WHERE r.payment_id = p.id ORDER BY r.id LIMIT 1) AS number
       FROM payments p JOIN students s ON s.id = p.student_id
       LEFT JOIN groups g ON g.id = p.group_id
       LEFT JOIN admin ad ON ad.id = p.created_by
      WHERE p.id IN (:ids)
        AND (:c::bigint IS NULL OR p.center_id = :c::bigint)
        AND (:b::bigint IS NULL OR p.branch_id IS NULL OR p.branch_id = :b::bigint)
      ORDER BY p.id`,
    { ids, c: centerId ?? null, b: branchId ?? null },
  );
  const found = rows.filter((r) => Number(r.amount) > 0);
  if (!found.length) return null;
  const first = found[0];
  const list = found.filter((r) => Number(r.student_id) === Number(first.student_id) && Number(r.center_id) === Number(first.center_id));
  const { academy, center } = await settingsOf(db, Number(first.center_id));
  const cancelled = list.every((r) => r.cancelled);
  const split = list.filter((r) => r.payment_type === 'yarim_naqt_yarim_karta');
  const types = [...new Set(list.map((r) => TYPES[r.payment_type] || r.payment_type || 'Naqd'))];
  const name = `${first.first_name || ''} ${first.last_name || ''}`.trim();

  const number = first.number || receiptNo(Number(first.id));
  const blocks = layout({
    academy,
    center,
    number,
    at: first.at,
    student: { name, phone: first.phone_number, password: first.password },
    items: list.map((r) => ({ group: r.group_name || '', month: Number(r.month), year: Number(r.year), amount: Number(r.amount) })),
    type: types.join(', '),
    cash: split.reduce((s, r) => s + Number(r.cash_amount || 0), 0),
    card: split.reduce((s, r) => s + Number(r.card_amount || 0), 0),
    admin: first.admin_name || undefined,
    cancelled: cancelled ? { at: first.cancelled, by: first.cancelled_by === 'Unknown' ? undefined : first.cancelled_by, reason: first.cancel_reason } : null,
  });
  return {
    number,
    ...size(academy),
    cancelled,
    blocks,
    student: name,
    student_id: Number(first.student_id),
    center_id: Number(first.center_id),
    amount: list.reduce((s, r) => s + Number(r.amount), 0),
    month: Number(first.month),
    year: Number(first.year),
  };
}

/* ------------------------------------------------------------------ PDF */

/** Splits into lines of at most `n` characters (the receipt is set in a fixed-width font). */
function wrap(text: string, n: number) {
  const out: string[] = [];
  for (const para of String(text).split('\n')) {
    let line = '';
    for (let word of para.split(/\s+/).filter(Boolean)) {
      while (word.length > n) {
        if (line) out.push(line), (line = '');
        out.push(word.slice(0, n));
        word = word.slice(n);
      }
      if (line && line.length + 1 + word.length > n) out.push(line), (line = word);
      else line = line ? `${line} ${word}` : word;
    }
    if (line) out.push(line);
  }
  return out;
}

/** The same receipt as the panel prints, as a one-page PDF (CSS px → PDF points at 0.75). */
export function receiptPdfOf(view: ReceiptView): Buffer {
  const k = 0.75;
  const W = view.width * k;
  const fs = view.fontSize * k;
  const pad = 16 * k;
  const inner = W - pad * 2;

  const draw = (pdf: MiniPdf) => {
    let y = 20 * k;
    const lines = (text: string, s: number, o: { bold?: boolean; color?: string; align?: 'left' | 'center' | 'right' } = {}) => {
      for (const line of wrap(text, Math.max(8, Math.floor(inner / (s * 0.6))))) {
        pdf.text(line, pad, y, { size: s, mono: true, width: inner, align: 'center', ...o });
        y += s * 1.35;
      }
    };
    const rule = (heavy?: boolean) => {
      y += (heavy ? 8 : 6) * k;
      for (let x = pad; x < W - pad; x += 5) pdf.line(x, y, Math.min(x + 3, W - pad), y, heavy ? '#333333' : '#999999', heavy ? 1.4 : 0.7);
      y += (heavy ? 9 : 7) * k;
    };
    const pair = (l: string, r: string, s: number, o: { bold?: boolean; color?: string } = {}) => {
      const ch = s * 0.6;
      const room = Math.floor(inner / ch);
      const left = wrap(l, l.length + r.length + 1 <= room ? room : Math.floor(room * 0.55));
      const right = wrap(r, Math.max(8, room - Math.max(...left.map((x) => x.length)) - 1));
      for (let i = 0; i < Math.max(left.length, right.length); i++) {
        if (left[i]) pdf.text(left[i], pad, y, { size: s, mono: true, color: o.color ?? '#555555', bold: o.bold });
        if (right[i]) pdf.text(right[i], pad, y, { size: s, mono: true, bold: true, color: o.color ?? '#111111', align: 'right', width: inner });
        y += s * 1.4;
      }
    };
    for (const b of view.blocks) {
      if (b.t === 'logo') {
        const h = pdf.image(b.src, W / 2, y, 100 * k, 44 * k);
        if (h) y += h + 6 * k;
      } else if (b.t === 'initial') lines(b.text, fs + 5 * k, { bold: true, color: '#b45309' });
      else if (b.t === 'title') lines(b.text.toUpperCase(), fs + 4 * k, { bold: true });
      else if (b.t === 'sub') lines(b.text, fs - 2 * k, { color: '#666666' });
      else if (b.t === 'heading') lines(b.text, fs, { bold: true });
      else if (b.t === 'thanks') lines(b.text, fs + k, { bold: true });
      else if (b.t === 'stamp') lines(b.text, fs + 4 * k, { bold: true, color: '#b91c1c' });
      else if (b.t === 'note' || b.t === 'text') lines(b.text, fs - 2 * k, { color: '#555555' });
      else if (b.t === 'rule') rule(b.heavy);
      else if (b.t === 'total') pair(b.l, b.r, fs + 3 * k, { bold: true, color: '#111111' });
      else if (b.t === 'row') pair(b.l, b.r, fs - k);
    }
    return y + 16 * k;
  };

  // Once to measure, once on a page of exactly that height.
  const height = draw(new MiniPdf(W, 4000));
  const pdf = new MiniPdf(W, height);
  draw(pdf);
  return pdf.toBuffer({ title: `Chek ${view.number}` });
}
