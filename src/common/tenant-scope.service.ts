import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import { Sequelize } from 'sequelize-typescript';
import { Op } from 'sequelize';
import { scopedCenterId } from './tenant-context';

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

const and = (where: any, cond: any) => (where ? { [Op.and]: [where, cond] } : cond);

@Injectable()
export class TenantScopeService implements OnApplicationBootstrap {
  private readonly log = new Logger('TenantScope');

  constructor(@InjectConnection() private readonly sequelize: Sequelize) {}

  // After every module has registered its models (forFeature + autoLoadModels).
  onApplicationBootstrap() {
    const scoped: string[] = [];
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
      scoped.push(table);
    }
    this.log.log(`Center isolation active on ${scoped.length} tables`);
  }
}
