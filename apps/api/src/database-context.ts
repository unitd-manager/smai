import { AsyncLocalStorage } from "node:async_hooks";

export type TenantDatabaseContext = {
  workspaceId: string;
  client: object;
};

export const tenantDatabaseContext = new AsyncLocalStorage<TenantDatabaseContext>();
