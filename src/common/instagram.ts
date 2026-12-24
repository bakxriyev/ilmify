/**
 * What an admin pastes from Instagram, reduced to what Instagram's own embed pages take.
 * No account or token is involved: the apps show the public profile or post in Instagram's frame.
 */
const NOT_NAMES = new Set(['p', 'reel', 'reels', 'tv', 'stories', 'explore', 'accounts', 'share', 'direct', 'about', 'legal']);

/** `@name`, `name` or a profile link → `name`; anything else → null. */
export function instagramName(input: unknown): string | null {
  const s = String(input ?? '').trim();
  const link = /^(?:https?:\/\/)?(?:www\.|m\.)?instagram\.com\/([^/?#]+)\/?(?:[?#].*)?$/i.exec(s);
  const name = (link ? link[1] : s.replace(/^@/, '')).toLowerCase();
  if (!/^[a-z0-9_](?:[a-z0-9._]{0,28}[a-z0-9_])?$/.test(name) || name.includes('..') || NOT_NAMES.has(name)) return null;
  return name;
}

/** A post or reel link → `p/CODE` or `reel/CODE`; anything else → null. */
export function instagramPost(input: unknown): string | null {
  const m = /^(?:https?:\/\/)?(?:www\.|m\.)?instagram\.com\/(?:[A-Za-z0-9._]+\/)?(p|reel|reels|tv)\/([A-Za-z0-9_-]{5,40})(?:[/?#].*)?$/i.exec(String(input ?? '').trim());
  if (!m) return null;
  return `${/^reel/i.test(m[1]) ? 'reel' : 'p'}/${m[2]}`;
}
