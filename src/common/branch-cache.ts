import { Sequelize } from 'sequelize-typescript';

/** Branch ids of each center, read on every staff request; kept for a short while. */
const TTL_MS = 30_000;
const cache = new Map<number, { at: number; ids: Set<number> }>();

export async function centerBranchIds(db: Sequelize, centerId: number): Promise<Set<number>> {
  const hit = cache.get(centerId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.ids;
  const rows: any[] = await db.query(`SELECT id FROM center_branches WHERE center_id = :c`, {
    replacements: { c: centerId },
    type: 'SELECT' as any,
  });
  const ids = new Set(rows.map((r) => Number(r.id)));
  cache.set(centerId, { at: Date.now(), ids });
  if (cache.size > 2000) cache.clear();
  return ids;
}

/** Call after creating, renaming or deleting a branch. */
export function forgetBranches(centerId?: number) {
  if (centerId) cache.delete(centerId);
  else cache.clear();
}
