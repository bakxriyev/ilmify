import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'crypto';
import { Logger } from '@nestjs/common';
import { jwtSecret } from '../../config/secrets';

/*
 * Merchant keys (Payme key, Click secret, Uzum/Paynet passwords) are stored encrypted
 * with AES-256-GCM. The encryption key comes from PAYMENT_SECRET_KEY; without it the
 * JWT secret is used, so set PAYMENT_SECRET_KEY in production and never change it.
 */
let warned = false;
function key() {
  const own = process.env.PAYMENT_SECRET_KEY;
  if (!own && !warned) {
    warned = true;
    new Logger('OnlinePayments').warn('PAYMENT_SECRET_KEY is not set: merchant keys are encrypted with a key derived from JWT_SECRET');
  }
  return createHash('sha256').update(own || `ilmify-payments:${jwtSecret()}`).digest();
}

export function seal(data: Record<string, string>): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv);
  const body = Buffer.concat([c.update(JSON.stringify(data), 'utf8'), c.final()]);
  return `v1:${Buffer.concat([iv, c.getAuthTag(), body]).toString('base64')}`;
}

export function open(sealed?: string | null): Record<string, string> {
  if (!sealed?.startsWith('v1:')) return {};
  try {
    const raw = Buffer.from(sealed.slice(3), 'base64');
    const d = createDecipheriv('aes-256-gcm', key(), raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    return JSON.parse(Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8'));
  } catch {
    return {};
  }
}

/** Constant-time string comparison. */
export function same(a: string, b: string) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

/** `Authorization: Basic …` → [login, password]. */
export function basic(header?: string): [string, string] | null {
  const m = /^Basic\s+(.+)$/i.exec(String(header || ''));
  if (!m) return null;
  const text = Buffer.from(m[1], 'base64').toString('utf8');
  const i = text.indexOf(':');
  return i < 0 ? null : [text.slice(0, i), text.slice(i + 1)];
}

export const newHookKey = () => randomBytes(18).toString('base64url');
