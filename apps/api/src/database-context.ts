import { AsyncLocalStorage } from "node:async_hooks";

export type TenantDatabaseContext = {
  workspaceId: string;
  tenantId: string;
  shardId: string | null;
  siteId?: string | null;
  client: object;
};

export const tenantDatabaseContext = new AsyncLocalStorage<TenantDatabaseContext>();
