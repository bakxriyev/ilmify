import { AsyncLocalStorage } from 'async_hooks';

/**
 * Per-request security context. Created by the request middleware in main.ts,
 * filled in by GlobalAuthGuard once the caller is authenticated, and read by
 * the Sequelize tenant hooks (TenantScopeService) on every query.
 */
export interface TenantContext {
  /** Center the caller is bound to. Undefined = no automatic scoping. */
  centerId?: number;
  /** 'admin' | 'director' | 'super_admin' | 'teacher' | 'parent' | 'student' | 'service' */
  principal?: string;
  userId?: number;
  /** Set while code deliberately needs to look across centers (login, cron, migrations). */
  bypass?: boolean;
  /**
   * Branch (filial) the admin is looking at. Undefined = the whole center ("Barchasi").
   * Only staff requests from the admin panel carry one; teachers, parents and students never do.
   */
  branchId?: number;
  /** True when the account itself is tied to this branch and may not look at others. */
  branchLocked?: boolean;
  /** Branch named in the request body (forms), already checked against the center. */
  writeBranchId?: number;
}

export const tenantStorage = new AsyncLocalStorage<TenantContext>();

export function currentTenant(): TenantContext | undefined {
  return tenantStorage.getStore();
}

/** The center every query is pinned to right now, or undefined when not scoped. */
export function scopedCenterId(): number | undefined {
  const ctx = tenantStorage.getStore();
  if (!ctx || ctx.bypass) return undefined;
  return ctx.centerId;
}

/** The branch every query on a branch table is pinned to right now, or undefined (whole center). */
export function scopedBranchId(): number | undefined {
  const ctx = tenantStorage.getStore();
  if (!ctx || ctx.bypass || !ctx.centerId) return undefined;
  return ctx.branchId;
}

/** Run `fn` without automatic center scoping (use sparingly, never with user input). */
export async function withoutTenantScope<T>(fn: () => Promise<T>): Promise<T> {
  const ctx = tenantStorage.getStore();
  return tenantStorage.run({ ...(ctx || {}), bypass: true }, fn);
}
