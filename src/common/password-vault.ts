import { Logger } from '@nestjs/common';
import { QueryTypes, Sequelize } from 'sequelize';
import { open, seal } from '../modules/online-payments/secrets';

/*
 * The platform owner wants to see the passwords of center accounts. Sign-in still checks the
 * bcrypt hash; next to it a copy is kept here, encrypted (AES-256-GCM, see secrets.ts), in its
 * own table so it never travels with the account rows. Only the super admin routes read it.
 */
let ready: Promise<unknown> | null = null;

function table(sequelize: Sequelize) {
  ready ??= sequelize
    .query(
      `CREATE TABLE IF NOT EXISTS admin_password_vault (
         admin_id BIGINT PRIMARY KEY REFERENCES admin(id) ON DELETE CASCADE,
         secret TEXT NOT NULL,
         updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
    )
    .catch((e) => {
      ready = null;
      throw e;
    });
  return ready;
}

/** Keeps the readable copy. A failure is logged and never stops the password change itself. */
export async function rememberPassword(sequelize: Sequelize, adminId: number, password: string) {
  try {
    await table(sequelize);
    await sequelize.query(
      `INSERT INTO admin_password_vault (admin_id, secret) VALUES (:id, :secret)
       ON CONFLICT (admin_id) DO UPDATE SET secret = excluded.secret, updated_at = now()`,
      { replacements: { id: Number(adminId), secret: seal({ p: password }) } },
    );
  } catch (e) {
    new Logger('PasswordVault').warn(`Password copy not saved for admin ${adminId}: ${(e as Error).message}`);
  }
}

/** admin id → password, for the accounts that have a copy. */
export async function readPasswords(sequelize: Sequelize, adminIds: number[]) {
  const out = new Map<number, string>();
  if (!adminIds.length) return out;
  await table(sequelize);
  const rows = (await sequelize.query('SELECT admin_id, secret FROM admin_password_vault WHERE admin_id IN (:ids)', {
    replacements: { ids: adminIds.map(Number) },
    type: QueryTypes.SELECT,
  })) as { admin_id: string; secret: string }[];
  for (const r of rows) {
    try {
      const p = open(r.secret).p;
      if (p) out.set(Number(r.admin_id), p);
    } catch {
      // Sealed with another key: shown as unknown until the password is set again.
    }
  }
  return out;
}
