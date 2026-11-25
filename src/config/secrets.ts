/**
 * One signing secret for every token type (admin, teacher, parent, student).
 * Production refuses to start with a missing or short secret; development warns.
 * Generate one with:  node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
 */
const isProd = () => process.env.NODE_ENV === 'production';

export function jwtSecret(): string {
  const secret = process.env.JWT_SECRET || '';
  if (secret.length >= 32) return secret;
  const msg = `JWT_SECRET is ${secret ? `too short (${secret.length} chars, need 32+)` : 'missing'}.`;
  if (isProd()) throw new Error(`${msg} Set a strong JWT_SECRET in the server .env before starting.`);
  if (!warned) {
    warned = true;
    // eslint-disable-next-line no-console
    console.warn(`[security] ${msg} Allowed in development only.`);
  }
  return secret || 'dev-only-insecure-secret-change-me';
}
let warned = false;

/** Shared key the internal Telegram bot sends as `x-service-key`. */
export function serviceApiKey(): string | null {
  const key = process.env.SERVICE_API_KEY || '';
  if (key.length >= 24) return key;
  if (isProd() && key) throw new Error('SERVICE_API_KEY is too short (need 24+ chars).');
  return key || null;
}

export function allowedOrigins(): string[] | true {
  const raw = process.env.CORS_ORIGINS || '';
  const list = raw.split(',').map((s) => s.trim()).filter(Boolean);
  // Every call is authorized by a Bearer token (no auth cookies), so an open
  // origin list is not a credential risk; set CORS_ORIGINS to lock it down.
  return list.length ? list : true;
}
