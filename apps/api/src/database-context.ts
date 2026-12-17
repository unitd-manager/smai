import { AsyncLocalStorage } from "node:async_hooks";

export type TenantDatabaseContext = {
  workspaceId: string;
  tenantId: string;
  shardId: string | null;
  siteId?: string | null;
  brandId?: string | null;
  client: object;
};

export const tenantDatabaseContext = new AsyncLocalStorage<TenantDatabaseContext>();

export function runWithTenantDatabaseContext<T>(
  context: TenantDatabaseContext,
  callback: () => T | PromiseLike<T>,
): Promise<T> {
  return tenantDatabaseContext.run(context, async () => await callback());
}
