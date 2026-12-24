import { BadRequestException } from '@nestjs/common';
import { mkdirSync, unlinkSync, writeFileSync } from 'fs';
import { join } from 'path';

/** What browsers can show, told by the file's first bytes, not by its name. */
function imageExt(b: Buffer): string {
  if (b[0] === 0xff && b[1] === 0xd8) return '.jpg';
  if (b[0] === 0x89 && b.toString('ascii', 1, 4) === 'PNG') return '.png';
  if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return '.webp';
  return '';
}

export const PROFILE_PHOTO = { limits: { fileSize: 8 * 1024 * 1024 } };

/** Writes uploads/<folder>/<folder>-<id>-<time>.<ext> and returns the bare file name, as the tables keep it. */
export function saveProfilePhoto(folder: 'teachers', id: number, file?: Express.Multer.File): string {
  const ext = file?.buffer?.length ? imageExt(file.buffer) : '';
  if (!ext) throw new BadRequestException('JPG, PNG yoki WEBP rasm yuklang');
  const dir = join(process.cwd(), 'uploads', folder);
  mkdirSync(dir, { recursive: true });
  const name = `${folder}-${id}-${Date.now()}${ext}`;
  writeFileSync(join(dir, name), file!.buffer);
  return name;
}

/** Removes a photo saved above; anything else (an admin's upload) stays on disk. */
export function dropProfilePhoto(folder: 'teachers', name?: string | null) {
  if (!name || !new RegExp(`^${folder}-\\d+-\\d+\\.(jpg|png|webp)$`).test(name)) return;
  try {
    unlinkSync(join(process.cwd(), 'uploads', folder, name));
  } catch {}
}
