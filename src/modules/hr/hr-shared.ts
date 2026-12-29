import { randomBytes } from 'crypto';
import { mkdir, readFile, unlink, writeFile } from 'fs/promises';
import { dirname, join, normalize } from 'path';

/* ------------------------------------------------------------------ schema */

export const HR_SCHEMA = `
CREATE TABLE IF NOT EXISTS hr_bots (
  center_id BIGINT PRIMARY KEY,
  bot_token VARCHAR(255) NOT NULL DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT FALSE,
  bot_username VARCHAR(64),
  bot_name VARCHAR(128),
  texts JSONB NOT NULL DEFAULT '{}'::jsonb,
  place VARCHAR(300),
  last_update_at TIMESTAMPTZ,
  last_error TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS hr_candidates (
  id BIGSERIAL PRIMARY KEY,
  center_id BIGINT NOT NULL,
  chat_id BIGINT NOT NULL,
  username VARCHAR(64),
  first_name VARCHAR(80),
  last_name VARCHAR(80),
  phone VARCHAR(20),
  about TEXT,
  step VARCHAR(10) NOT NULL DEFAULT 'first',
  status VARCHAR(12) NOT NULL DEFAULT 'new',
  interview_at TIMESTAMPTZ,
  interview_place VARCHAR(300),
  note TEXT,
  blocked BOOLEAN NOT NULL DEFAULT FALSE,
  unread INTEGER NOT NULL DEFAULT 0,
  seen_at TIMESTAMPTZ,
  submitted_at TIMESTAMPTZ,
  status_at TIMESTAMPTZ,
  last_message_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (center_id, chat_id)
);
CREATE INDEX IF NOT EXISTS hr_candidates_list ON hr_candidates (center_id, status, submitted_at);
CREATE TABLE IF NOT EXISTS hr_files (
  id BIGSERIAL PRIMARY KEY,
  center_id BIGINT NOT NULL,
  candidate_id BIGINT NOT NULL REFERENCES hr_candidates(id) ON DELETE CASCADE,
  kind VARCHAR(12) NOT NULL,
  name VARCHAR(200) NOT NULL,
  mime VARCHAR(120) NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  duration INTEGER,
  file_id VARCHAR(255) NOT NULL,
  file_uid VARCHAR(64) NOT NULL,
  path VARCHAR(300),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (candidate_id, kind, file_uid)
);
CREATE TABLE IF NOT EXISTS hr_messages (
  id BIGSERIAL PRIMARY KEY,
  center_id BIGINT NOT NULL,
  candidate_id BIGINT NOT NULL REFERENCES hr_candidates(id) ON DELETE CASCADE,
  from_admin BOOLEAN NOT NULL,
  auto BOOLEAN NOT NULL DEFAULT FALSE,
  kind VARCHAR(12) NOT NULL DEFAULT 'text',
  text TEXT NOT NULL DEFAULT '',
  file_id VARCHAR(255),
  file_name VARCHAR(200),
  mime VARCHAR(120),
  duration INTEGER,
  sender VARCHAR(120),
  tg_message_id BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS hr_messages_chat ON hr_messages (candidate_id, id);
CREATE TABLE IF NOT EXISTS hr_events (
  id BIGSERIAL PRIMARY KEY,
  center_id BIGINT NOT NULL,
  candidate_id BIGINT NOT NULL REFERENCES hr_candidates(id) ON DELETE CASCADE,
  kind VARCHAR(12) NOT NULL,
  detail VARCHAR(300) NOT NULL DEFAULT '',
  by_name VARCHAR(120),
  notified BOOLEAN,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS hr_events_candidate ON hr_events (candidate_id, id);
`;

/* ---------------------------------------------------------------- statuses */

export const STATUSES = ['new', 'in_progress', 'interview', 'accepted', 'rejected'] as const;
export type Status = (typeof STATUSES)[number];

/** What the candidate reads about their application. */
export const STATUS_FOR_CANDIDATE: Record<Status, string> = {
  new: 'Yuborildi, ko‘rib chiqilishini kutmoqda',
  in_progress: 'Ko‘rib chiqilmoqda',
  interview: 'Suhbatga taklif qilindingiz',
  accepted: 'Qabul qilindingiz',
  rejected: 'Rad etildi',
};

export const TEXT_KEYS = ['greeting', 'in_progress', 'interview', 'accepted', 'rejected'] as const;
export type TextKey = (typeof TEXT_KEYS)[number];
export const DEFAULT_TEXTS: Record<TextKey, string> = {
  greeting: 'Assalomu alaykum! Bu {markaz} o‘quv markazining ishga qabul boti.\n\nArizani to‘ldirish 3–5 daqiqa oladi: ism, familiya, telefon raqam, sertifikatlar, o‘zingiz haqingizda qisqacha matn va ovozli xabar.',
  in_progress: 'Assalomu alaykum, {ism}! Arizangizni ko‘rib chiqyapmiz. Natijani shu bot orqali yozamiz.',
  interview: 'Assalomu alaykum, {ism}! Sizni {markaz} o‘quv markaziga suhbatga taklif qilamiz.\n\nKuni: {sana}\nVaqti: {vaqt}\nManzil: {manzil}\n\nKela olmasangiz, shu yerga yozib qoldiring.',
  accepted: 'Tabriklaymiz, {ism}! Siz {markaz} jamoasiga qabul qilindingiz. Keyingi qadamlarni shu yerda yozamiz.',
  rejected: 'Assalomu alaykum, {ism}! {markaz} o‘quv markaziga qiziqish bildirganingiz uchun rahmat. Afsuski, bu safar sizni ishga taklif qila olmaymiz. Ishlaringizga omad tilaymiz!',
};

const MONTHS = ['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avgust', 'sentabr', 'oktabr', 'noyabr', 'dekabr'];
/** Day and time in Tashkent (no daylight saving there). */
export function dayAndTime(at: Date | string | null) {
  if (!at) return { sana: '', vaqt: '' };
  const d = new Date(new Date(at).getTime() + 5 * 3_600_000);
  return { sana: `${d.getUTCDate()}-${MONTHS[d.getUTCMonth()]}`, vaqt: d.toISOString().slice(11, 16) };
}

/** Fills {ism}, {sana}…; a line whose only value is empty (no address, say) is left out. */
export function fill(template: string, v: Record<string, string>) {
  return template
    .split('\n')
    .filter((line) => {
      const keys = [...line.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).filter((k) => k in v);
      return !(keys.length === 1 && !v[keys[0]] && /^[^{]{0,24}:\s*\{\w+\}\s*$/.test(line));
    })
    .join('\n')
    .replace(/\{(\w+)\}/g, (all, k) => (k in v ? v[k] : all))
    .trim();
}

export const esc = (s: any) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Same rule as the panel's menu: a director, an admin without limits, or one who was given "Kandidatlar". */
export function canSeeHr(a: { role?: string; permissions?: any } | undefined) {
  if (!a) return false;
  if (a.role === 'director' || a.role === 'super_admin' || !a.permissions) return true;
  try {
    const p = typeof a.permissions === 'string' ? JSON.parse(a.permissions) : a.permissions;
    if (!p) return true;
    return 'nav:/hr' in p ? p['nav:/hr'] === true : p.hr === true;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------- files */

/** Certificates and voices are personal: kept outside the public /uploads folder, read only through the API. */
const FILES_ROOT = () => join(process.cwd(), 'private-files');

export async function saveFile(center: number, ext: string, data: Buffer) {
  const rel = join('hr', String(center), `${randomBytes(16).toString('hex')}${/^\.[a-z0-9]{1,5}$/.test(ext) ? ext : ''}`);
  const full = join(FILES_ROOT(), rel);
  await mkdir(dirname(full), { recursive: true });
  await writeFile(full, data);
  return rel;
}
const inRoot = (rel: string) => {
  const full = normalize(join(FILES_ROOT(), rel));
  if (!full.startsWith(join(FILES_ROOT(), 'hr'))) throw new Error('path');
  return full;
};
export const loadFile = (rel: string) => readFile(inRoot(rel));
export const dropFile = async (rel?: string | null) => {
  if (rel) await unlink(inRoot(rel)).catch(() => undefined);
};

/* ---------------------------------------------------------------- telegram */

export const MAX_FILE = 20 * 1024 * 1024; // what a bot may download from Telegram

/** TELEGRAM_API_ROOT points at a self-hosted Bot API server, when there is one. */
const root = () => (process.env.TELEGRAM_API_ROOT || 'https://api.telegram.org').replace(/\/+$/, '');

export class TgError extends Error {
  constructor(message: string, readonly code: number) {
    super(message);
  }
  /** The person stopped the bot, deleted the account, or never opened this bot. */
  get gone() {
    return this.code === 403 || /chat not found/i.test(this.message);
  }
}

async function answer(res: any) {
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || !data?.ok) throw new TgError(data?.description || `Telegram ${res.status}`, Number(data?.error_code) || res.status);
  return data.result;
}

export async function tg(token: string, method: string, params: any = {}, timeout = 10_000): Promise<any> {
  return answer(
    await fetch(`${root()}/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(timeout),
    }),
  );
}

export async function tgUpload(token: string, method: string, field: string, file: { data: Buffer; name: string; mime: string }, params: Record<string, string>) {
  const form = new FormData();
  for (const [k, v] of Object.entries(params)) form.append(k, v);
  form.append(field, new Blob([new Uint8Array(file.data)], { type: file.mime }), file.name);
  return answer(await fetch(`${root()}/bot${token}/${method}`, { method: 'POST', body: form, signal: AbortSignal.timeout(60_000) }));
}

export async function tgDownload(token: string, fileId: string): Promise<Buffer> {
  const f = await tg(token, 'getFile', { file_id: fileId });
  if (!f?.file_path) throw new TgError('Fayl topilmadi', 404);
  const res = await fetch(`${root()}/file/bot${token}/${f.file_path}`, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new TgError('Faylni yuklab bo‘lmadi', res.status);
  return Buffer.from(await res.arrayBuffer());
}
