import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import { Sequelize } from 'sequelize-typescript';

/**
 * Branches (filiallar), enforced by the database itself so no write path can skip them:
 *
 *  - every center has exactly one main branch ("Asosiy filial"), created on demand;
 *  - students, teachers, groups, rooms, expenses and leads always carry a branch: a row
 *    inserted without one lands in the center's main branch, and a branch from another
 *    center is refused;
 *  - a payment belongs to the branch of its group (else of its student), and follows the
 *    group when the group moves to another branch;
 *  - an admin account may be tied to one branch (admin.branch_id); NULL means every branch.
 *
 * Idempotent; runs on every start. Same SQL lives in migrations/2026-12-16-branches.sql.
 */
export const BRANCH_TABLES = ['students', 'teachers', 'groups', 'rooms', 'expenses', 'leads'] as const;

export const BRANCH_SCHEMA_SQL = `
ALTER TABLE center_branches ADD COLUMN IF NOT EXISTS is_main BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE center_branches ADD COLUMN IF NOT EXISTS sort_order INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX IF NOT EXISTS center_branches_center_name_uq ON center_branches (center_id, lower(name));
CREATE UNIQUE INDEX IF NOT EXISTS center_branches_one_main_uq ON center_branches (center_id) WHERE is_main;

-- Every center gets a main branch; an existing first branch becomes main.
UPDATE center_branches b SET is_main = true
 WHERE b.id = (SELECT MIN(x.id) FROM center_branches x WHERE x.center_id = b.center_id)
   AND NOT EXISTS (SELECT 1 FROM center_branches y WHERE y.center_id = b.center_id AND y.is_main);
INSERT INTO center_branches (center_id, name, is_main, "createdAt", "updatedAt")
SELECT c.id, 'Asosiy filial', true, NOW(), NOW() FROM education_centers c
 WHERE NOT EXISTS (SELECT 1 FROM center_branches b WHERE b.center_id = c.id);

CREATE OR REPLACE FUNCTION ilmify_main_branch(c BIGINT) RETURNS BIGINT AS $fn$
DECLARE b BIGINT;
BEGIN
  IF c IS NULL THEN RETURN NULL; END IF;
  SELECT id INTO b FROM center_branches WHERE center_id = c ORDER BY is_main DESC, id ASC LIMIT 1;
  IF b IS NULL THEN
    INSERT INTO center_branches (center_id, name, is_main, "createdAt", "updatedAt")
    VALUES (c, 'Asosiy filial', true, NOW(), NOW()) ON CONFLICT DO NOTHING;
    SELECT id INTO b FROM center_branches WHERE center_id = c ORDER BY is_main DESC, id ASC LIMIT 1;
  END IF;
  RETURN b;
END $fn$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION ilmify_fill_branch() RETURNS trigger AS $fn$
DECLARE bc BIGINT;
BEGIN
  IF NEW.branch_id IS NULL THEN
    NEW.branch_id := ilmify_main_branch(NEW.center_id);
  ELSIF NEW.center_id IS NOT NULL THEN
    SELECT center_id INTO bc FROM center_branches WHERE id = NEW.branch_id;
    IF bc IS DISTINCT FROM NEW.center_id THEN
      RAISE EXCEPTION 'Filial boshqa markazga tegishli (branch %, center %)', NEW.branch_id, NEW.center_id
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $fn$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION ilmify_payment_branch() RETURNS trigger AS $fn$
DECLARE b BIGINT;
BEGIN
  IF TG_OP = 'INSERT' OR NEW.branch_id IS NULL
     OR (NEW.group_id IS NOT NULL AND NEW.group_id IS DISTINCT FROM OLD.group_id) THEN
    b := NULL;
    IF NEW.group_id IS NOT NULL THEN SELECT branch_id INTO b FROM groups WHERE id = NEW.group_id; END IF;
    IF b IS NULL AND NEW.student_id IS NOT NULL THEN SELECT branch_id INTO b FROM students WHERE id = NEW.student_id; END IF;
    IF b IS NULL THEN b := ilmify_main_branch(NEW.center_id); END IF;
    NEW.branch_id := b;
  END IF;
  RETURN NEW;
END $fn$ LANGUAGE plpgsql;

-- A group that moves to another branch takes its payments along, so a month's
-- roster (by group) and its money (by payment) always agree.
CREATE OR REPLACE FUNCTION ilmify_group_moved() RETURNS trigger AS $fn$
BEGIN
  IF NEW.branch_id IS DISTINCT FROM OLD.branch_id AND NEW.branch_id IS NOT NULL THEN
    UPDATE payments SET branch_id = NEW.branch_id WHERE group_id = NEW.id;
  END IF;
  RETURN NEW;
END $fn$ LANGUAGE plpgsql;
`;

function tableSql(t: string) {
  return `
ALTER TABLE "${t}" ADD COLUMN IF NOT EXISTS branch_id BIGINT REFERENCES center_branches(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS "${t}_center_branch_idx" ON "${t}" (center_id, branch_id);
DROP TRIGGER IF EXISTS "${t}_fill_branch" ON "${t}";
CREATE TRIGGER "${t}_fill_branch" BEFORE INSERT OR UPDATE OF branch_id, center_id ON "${t}"
  FOR EACH ROW EXECUTE FUNCTION ilmify_fill_branch();
UPDATE "${t}" SET branch_id = ilmify_main_branch(center_id) WHERE branch_id IS NULL AND center_id IS NOT NULL;
`;
}

export const BRANCH_TAIL_SQL = `
ALTER TABLE payments ADD COLUMN IF NOT EXISTS branch_id BIGINT REFERENCES center_branches(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS payments_center_branch_idx ON payments (center_id, branch_id, year, month);
DROP TRIGGER IF EXISTS payments_branch ON payments;
CREATE TRIGGER payments_branch BEFORE INSERT OR UPDATE OF group_id, branch_id ON payments
  FOR EACH ROW EXECUTE FUNCTION ilmify_payment_branch();
UPDATE payments SET branch_id = NULL WHERE branch_id IS NULL;

DROP TRIGGER IF EXISTS groups_moved_branch ON groups;
CREATE TRIGGER groups_moved_branch AFTER UPDATE OF branch_id ON groups
  FOR EACH ROW EXECUTE FUNCTION ilmify_group_moved();

ALTER TABLE admin ADD COLUMN IF NOT EXISTS branch_id BIGINT REFERENCES center_branches(id) ON DELETE SET NULL;

-- A student's own monthly price in a group (discounts, special deals). NULL = the group's price.
ALTER TABLE group_students ADD COLUMN IF NOT EXISTS custom_price NUMERIC(12,2);

-- What a student owes for one month of one group, set by hand (a discount, a forgiven month, a
-- correction). It replaces the computed price for that month only; the group's price is unchanged.
CREATE TABLE IF NOT EXISTS payment_adjustments (
  id SERIAL PRIMARY KEY,
  center_id INTEGER NOT NULL,
  student_id BIGINT NOT NULL,
  group_id BIGINT NOT NULL,
  month SMALLINT NOT NULL,
  year SMALLINT NOT NULL,
  due_amount NUMERIC(12,2) NOT NULL,
  base_amount NUMERIC(12,2),
  reason VARCHAR(200),
  created_by VARCHAR(120),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (student_id, group_id, month, year)
);
CREATE INDEX IF NOT EXISTS payment_adjustments_center_month ON payment_adjustments (center_id, year, month);

-- Who changed a payment and why it was cancelled (the audit log keeps the full history).
ALTER TABLE payments ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS edited_by VARCHAR(120);
ALTER TABLE payments ADD COLUMN IF NOT EXISTS edit_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS cancel_reason VARCHAR(300);
ALTER TABLE payments ADD COLUMN IF NOT EXISTS cancelled_by VARCHAR(120);
`;

export function fullBranchSql() {
  return BRANCH_SCHEMA_SQL + BRANCH_TABLES.map(tableSql).join('') + BRANCH_TAIL_SQL;
}

@Injectable()
export class BranchSchemaService implements OnModuleInit {
  private readonly log = new Logger('Branches');

  constructor(@InjectConnection() private readonly db: Sequelize) {}

  async onModuleInit() {
    try {
      await this.db.transaction(async (transaction) => {
        // One instance at a time when several start together.
        await this.db.query(`SELECT pg_advisory_xact_lock(hashtext('ilmify.branches.schema'))`, { transaction });
        await this.db.query(fullBranchSql(), { transaction });
      });
      this.log.log('Branch schema ready');
    } catch (e: any) {
      this.log.error(`Branch schema failed: ${e?.message || e}`);
      throw e;
    }
  }
}
