import { QueryTypes, Sequelize, Transaction } from 'sequelize';

/**
 * Columns that point at another table. Older tables have no foreign key on them, so the name is
 * all there is to go by.
 */
const BY_NAME: Record<string, string> = {
  center_id: 'education_centers',
  education_center_id: 'education_centers',
  branch_id: 'center_branches',
  group_id: 'groups',
  student_id: 'students',
  teacher_id: 'teachers',
  parent_id: 'parents',
  message_id: 'chat_messages',
};

interface Link { child: string; col: string; parent: string; key: string; guard?: string }

const q = (name: string) => `"${name.replace(/"/g, '""')}"`;

/**
 * Deletes a center with everything that belongs to it, deepest rows first. The links are read
 * from the database itself, so tables added later are covered too.
 */
export async function purgeCenter(sequelize: Sequelize, centerId: number, transaction: Transaction) {
  const select = <T>(sql: string) => sequelize.query(sql, { type: QueryTypes.SELECT, transaction }) as Promise<T[]>;

  const columns = await select<{ t: string; c: string }>(
    `SELECT table_name AS t, column_name AS c FROM information_schema.columns
      WHERE table_schema = current_schema()`,
  );
  const tables = new Map<string, Set<string>>();
  for (const { t, c } of columns) {
    if (!tables.has(t)) tables.set(t, new Set());
    tables.get(t)!.add(c);
  }

  // Foreign keys. "SET NULL" ones are left to the database: those rows are meant to survive.
  const links: Link[] = await select<Link>(
    `SELECT ch.relname AS child, a.attname AS col, pa.relname AS parent, b.attname AS key
       FROM pg_constraint k
       JOIN pg_class ch ON ch.oid = k.conrelid
       JOIN pg_class pa ON pa.oid = k.confrelid
       JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = k.conkey[1]
       JOIN pg_attribute b ON b.attrelid = k.confrelid AND b.attnum = k.confkey[1]
      WHERE k.contype = 'f' AND k.confdeltype <> 'n' AND array_length(k.conkey, 1) = 1
        AND ch.relnamespace = current_schema()::regnamespace`,
  );

  for (const [child, cols] of tables) {
    const own = cols.has('center_id') || cols.has('education_center_id');
    for (const col of cols) {
      let parent = BY_NAME[col];
      if (col === 'room_id' && /^chat_/.test(child)) parent = 'chat_rooms';
      if (!parent || parent === child || !tables.has(parent)) continue;
      if (links.some((l) => l.child === child && l.col === col)) continue;
      const isCenter = parent === 'education_centers';
      // A table with its own center column is decided by it; other links only fill the rows that
      // never got a center written.
      const guard = own && !isCenter ? `${cols.has('center_id') ? 'center_id' : 'education_center_id'} IS NULL` : undefined;
      links.push({ child, col, parent, key: 'id', guard });
    }
  }

  const remove = async (table: string, where: string, path: Set<string>): Promise<void> => {
    for (const l of links) {
      if (l.parent !== table || path.has(l.child)) continue;
      const rows = `${q(l.col)} IN (SELECT ${q(l.key)} FROM ${q(table)} WHERE ${where})${l.guard ? ` AND ${l.guard}` : ''}`;
      const [hit] = await select<{ found: boolean }>(`SELECT EXISTS (SELECT 1 FROM ${q(l.child)} WHERE ${rows}) AS found`);
      if (hit?.found) await remove(l.child, rows, new Set([...path, l.child]));
    }
    await sequelize.query(`DELETE FROM ${q(table)} WHERE ${where}`, { transaction });
  };

  await remove('education_centers', `id = ${Math.trunc(centerId)}`, new Set(['education_centers']));
}
