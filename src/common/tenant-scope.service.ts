import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import { Sequelize } from 'sequelize-typescript';
import { Op } from 'sequelize';
import { currentTenant, scopedBranchId, scopedCenterId } from './tenant-context';

/**
 * Pins every Sequelize query on a table that has a `center_id` column to the
 * caller's center, so a forgotten `where` can never read, change or delete
 * another center's rows. Applies only inside an authenticated, center-bound
 * request (see GlobalAuthGuard); logins, cron jobs and the super admin are
 * unaffected.
 */

/** Tables whose rows with NULL center_id are shared, readable by every center. */
const SHARED_WHEN_NULL = new Set([
  'notifications',
  'notification_templates',
  'sms_templates',
  'receipt_templates',
]);

/** Tables never scoped automatically. */
const EXCLUDED = new Set([
  'education_centers', // the tenant table itself: its key is `id`
]);

/**
 * Tables that carry a branch_id and are pinned to the admin's chosen branch (filial).
 * `admin` has the column too, but there it means "this account works in that branch",
 * so it is never filtered by it; printer_agents keep their own meaning.
 */
const NOT_BRANCH_SCOPED = new Set(['admin', 'printer_agents', 'center_branches']);

const and = (where: any, cond: any) => (where ? { [Op.and]: [where, cond] } : cond);

@Injectable()
export class TenantScopeService implements OnApplicationBootstrap {
  private readonly log = new Logger('TenantScope');

  constructor(@InjectConnection() private readonly sequelize: Sequelize) {}

  // After every module has registered its models (forFeature + autoLoadModels).
  onApplicationBootstrap() {
    const scoped: string[] = [];
    const branchScoped: string[] = [];
    for (const model of Object.values(this.sequelize.models)) {
      const table = String((model as any).getTableName?.() ?? model.tableName);
      if (EXCLUDED.has(table) || !(model as any).rawAttributes?.center_id) continue;
      const shared = SHARED_WHEN_NULL.has(table);
      const readCond = (c: number) => (shared ? { center_id: { [Op.or]: [c, null] } } : { center_id: c });

      model.addHook('beforeFind', 'tenantScope', (options: any) => {
        const c = scopedCenterId();
        if (c) options.where = and(options.where, readCond(c));
      });
      model.addHook('beforeCount', 'tenantScope', (options: any) => {
        const c = scopedCenterId();
        if (c) options.where = and(options.where, readCond(c));
      });
      // Writes are always strict: a center can't edit or delete shared rows.
      model.addHook('beforeBulkUpdate', 'tenantScope', (options: any) => {
        const c = scopedCenterId();
        if (!c) return;
        options.where = and(options.where, { center_id: c });
        if (options.attributes && 'center_id' in options.attributes) options.attributes.center_id = c;
      });
      model.addHook('beforeBulkDestroy', 'tenantScope', (options: any) => {
        const c = scopedCenterId();
        if (c) options.where = and(options.where, { center_id: c });
      });
      model.addHook('beforeCreate', 'tenantScope', (instance: any) => {
        const c = scopedCenterId();
        if (c) instance.set('center_id', c);
      });
      model.addHook('beforeBulkCreate', 'tenantScope', (instances: any[]) => {
        const c = scopedCenterId();
        if (c) instances.forEach((i) => i.set('center_id', c));
      });
      model.addHook('beforeUpdate', 'tenantScope', (instance: any) => {
        const c = scopedCenterId();
        if (c && instance.changed?.('center_id')) instance.set('center_id', c);
      });
      // Model.sum / min / max skip the find hooks: pin them here as well.
      const hasBranch = !!(model as any).rawAttributes?.branch_id && !NOT_BRANCH_SCOPED.has(table);
      const aggregate = (model as any).aggregate;
      (model as any).aggregate = function (field: any, fn: any, options: any = {}) {
        const c = scopedCenterId();
        const b = hasBranch ? scopedBranchId() : undefined;
        if (c || b) {
          options = { ...options };
          if (c) options.where = and(options.where, readCond(c));
          if (b) options.where = and(options.where, { branch_id: b });
        }
        return aggregate.call(this, field, fn, options);
      };

      if (hasBranch) {
        this.addBranchHooks(model);
        branchScoped.push(table);
      }
      scoped.push(table);
    }
    this.log.log(`Center isolation active on ${scoped.length} tables`);
    this.log.log(`Branch isolation active on ${branchScoped.length} tables: ${branchScoped.join(', ')}`);
  }

  /**
   * Branch (filial) isolation, on top of the center one. Reads see only the chosen branch;
   * new rows land in it (or in the branch a form named, checked by GlobalAuthGuard); an admin
   * tied to a branch can never move a row out of it. With no branch chosen ("Barchasi") the
   * whole center is visible and rows without a branch go to the main one (database trigger).
   */
  private addBranchHooks(model: any) {
    const scopeRead = (options: any) => {
      const b = scopedBranchId();
      if (b) options.where = and(options.where, { branch_id: b });
    };
    model.addHook('beforeFind', 'branchScope', scopeRead);
    model.addHook('beforeCount', 'branchScope', scopeRead);
    model.addHook('beforeBulkDestroy', 'branchScope', scopeRead);
    model.addHook('beforeBulkUpdate', 'branchScope', (options: any) => {
      const b = scopedBranchId();
      if (!b) return;
      options.where = and(options.where, { branch_id: b });
      if (currentTenant()?.branchLocked && options.attributes && 'branch_id' in options.attributes) {
        options.attributes.branch_id = b;
      }
    });
    const place = (instance: any) => {
      const ctx = currentTenant();
      if (!ctx || ctx.bypass || !ctx.centerId) return;
      if (ctx.branchLocked && ctx.branchId) {
        instance.set('branch_id', ctx.branchId);
        return;
      }
      if (!instance.get('branch_id')) {
        const b = ctx.writeBranchId ?? ctx.branchId;
        if (b) instance.set('branch_id', b);
      }
    };
    model.addHook('beforeCreate', 'branchScope', place);
    model.addHook('beforeBulkCreate', 'branchScope', (instances: any[]) => instances.forEach(place));
    model.addHook('beforeUpdate', 'branchScope', (instance: any) => {
      const ctx = currentTenant();
      if (!ctx?.branchId || !instance.changed?.('branch_id')) return;
      if (ctx.branchLocked) {
        instance.set('branch_id', ctx.branchId);
      } else if (Number(instance.get('branch_id')) !== ctx.branchId) {
        // A deliberate move to another branch: the rest of this request (re-reading the row
        // for the response) looks at the whole center, or the moved row would 404.
        ctx.branchId = undefined;
      }
    });
  }
}
