import assert from "node:assert/strict";
import test from "node:test";
import { runWithTenantDatabaseContext, tenantDatabaseContext } from "../src/database-context.js";
import { centralPrisma, prisma } from "../src/db.js";
import { groupTenantWorkspaces } from "../src/services/group-tenant-workspaces.js";
import { scopeTenantQueryArgs } from "../src/services/tenant-db.js";

test("tenant models cannot be accessed without workspace context", () => {
  assert.throws(() => prisma.brand, /Workspace database context is required/);
  assert.equal(prisma.tenantShard, centralPrisma.tenantShard);
  assert.equal(prisma.tenantShardAllocator, centralPrisma.tenantShardAllocator);
});

test("lazy tenant queries are awaited before workspace context exits", async () => {
  class LazyTenantQuery implements PromiseLike<string | undefined> {
    then<TResult1 = string | undefined, TResult2 = never>(
      onfulfilled?: ((value: string | undefined) => TResult1 | PromiseLike<TResult1>) | null,
      onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
    ): PromiseLike<TResult1 | TResult2> {
      return Promise.resolve(tenantDatabaseContext.getStore()?.workspaceId).then(onfulfilled, onrejected);
    }
  }

  const result = await runWithTenantDatabaseContext({
    workspaceId: "workspace-a",
    tenantId: "tenant-a",
    shardId: "shard-a",
    client: {},
  }, () => new LazyTenantQuery());
  assert.equal(result, "workspace-a");
});

test("tenant models use the workspace-scoped client while central models remain available", () => {
  const tenantBrandDelegate = { findMany: "tenant-brand-delegate" };
  tenantDatabaseContext.run(
    { workspaceId: "workspace-a", tenantId: "tenant-a", shardId: "shard-a", client: { brand: tenantBrandDelegate } },
    () => {
      assert.equal(prisma.brand, tenantBrandDelegate);
      assert.equal(prisma.user, centralPrisma.user);
    },
  );
});

test("tenant query scoping overrides caller workspace filters and scopes writes", () => {
  assert.deepEqual(scopeTenantQueryArgs("Post", "findMany", {
    where: { workspaceId: "workspace-b", status: "DRAFT" },
  }, "workspace-a"), {
    where: { workspaceId: "workspace-a", status: "DRAFT" },
  });
  assert.deepEqual(scopeTenantQueryArgs("MediaAsset", "create", {
    data: { workspaceId: "workspace-b", fileName: "asset.png" },
  }, "workspace-a"), {
    data: { workspaceId: "workspace-a", fileName: "asset.png" },
  });
  assert.deepEqual(scopeTenantQueryArgs("Site", "create", {
    data: { workspaceId: "workspace-b", siteId: "site-a", name: "Example" },
  }, "workspace-a"), {
    data: { workspaceId: "workspace-a", siteId: "site-a", name: "Example" },
  });
  assert.deepEqual(scopeTenantQueryArgs("InboxItem", "deleteMany", {}, "workspace-a"), {
    where: { workspaceId: "workspace-a" },
  });
});

test("selected site IDs scope site-owned reads and writes", () => {
  assert.deepEqual(scopeTenantQueryArgs("Post", "findMany", {
    where: { workspaceId: "workspace-b", siteId: "site-b", status: "DRAFT" },
  }, "workspace-a", "site-a"), {
    where: { workspaceId: "workspace-a", siteId: "site-a", status: "DRAFT" },
  });
  assert.deepEqual(scopeTenantQueryArgs("MediaAsset", "create", {
    data: { workspaceId: "workspace-b", siteId: "site-b", fileName: "asset.png" },
  }, "workspace-a", "site-a"), {
    data: { workspaceId: "workspace-a", siteId: "site-a", fileName: "asset.png" },
  });
});

test("existing workspaces are grouped without exceeding configured shard capacity", () => {
  assert.deepEqual(groupTenantWorkspaces(["w1", "w2", "w3", "w4", "w5", "w6"], 5), [
    ["w1", "w2", "w3", "w4", "w5"],
    ["w6"],
  ]);
  assert.throws(() => groupTenantWorkspaces(["w1"], 0), /positive safe integer/);
});

test("shared templates are readable globally but writes remain workspace-scoped", () => {
  assert.deepEqual(scopeTenantQueryArgs("Template", "findMany", {
    where: { workspaceId: "workspace-b", format: "square" },
  }, "workspace-a"), {
    where: {
      format: "square",
      AND: [{ OR: [{ workspaceId: "workspace-a" }, { workspaceId: null }] }],
    },
  });
  assert.deepEqual(scopeTenantQueryArgs("Template", "create", {
    data: { workspaceId: null, name: "private template" },
  }, "workspace-a"), {
    data: { workspaceId: "workspace-a", name: "private template" },
  });
});
