import assert from "node:assert/strict";
import test from "node:test";
import { runWithTenantDatabaseContext, tenantDatabaseContext } from "../src/database-context.js";
import { centralPrisma, prisma } from "../src/db.js";
import { groupTenantWorkspaces } from "../src/services/group-tenant-workspaces.js";
import { createMediaObjectReferenceKey, createMediaObjectReferenceOwnerKey, createMediaObjectScopeKey } from "../src/services/media-object-scope.js";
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

test("media scope keys keep workspace, site, and brand deduplication boundaries", () => {
  const workspaceScope = createMediaObjectScopeKey({
    workspaceId: "workspace-a",
    siteId: null,
    brandId: null,
  });
  assert.match(workspaceScope, /^[a-f0-9]{64}$/);
  assert.equal(workspaceScope, createMediaObjectScopeKey({
    workspaceId: "workspace-a",
    siteId: null,
    brandId: null,
  }));
  assert.notEqual(workspaceScope, createMediaObjectScopeKey({
    workspaceId: "workspace-b",
    siteId: null,
    brandId: null,
  }));
  assert.notEqual(workspaceScope, createMediaObjectScopeKey({
    workspaceId: "workspace-a",
    siteId: "site-a",
    brandId: null,
  }));
  assert.notEqual(workspaceScope, createMediaObjectScopeKey({
    workspaceId: "workspace-a",
    siteId: null,
    brandId: "brand-a",
  }));
});

test("tenant writes derive scoped media keys and preserve legacy asset upload behavior", () => {
  const scopedObject = scopeTenantQueryArgs("MediaObject", "create", {
    data: {
      workspaceId: "workspace-b",
      siteId: "site-b",
      brandId: "brand-a",
      scopeKey: "caller-controlled",
      sha256: "a".repeat(64),
      mimeType: "image/png",
      sizeBytes: 10,
      storageKey: "workspace-a/object",
    },
  }, "workspace-a");
  assert.deepEqual(scopedObject.data, {
    workspaceId: "workspace-a",
    siteId: "site-b",
    brandId: "brand-a",
    scopeKey: createMediaObjectScopeKey({
      workspaceId: "workspace-a",
      siteId: "site-b",
      brandId: "brand-a",
    }),
    sha256: "a".repeat(64),
    mimeType: "image/png",
    sizeBytes: 10,
    storageKey: "workspace-a/object",
  });

  const linkedAsset = scopeTenantQueryArgs("MediaAsset", "create", {
    data: {
      workspaceId: "workspace-b",
      siteId: null,
      brandId: "brand-a",
      mediaObjectId: "object-a",
      fileName: "asset.png",
    },
  }, "workspace-a");
  assert.equal(
    (linkedAsset.data as Record<string, unknown>).mediaObjectScopeKey,
    createMediaObjectScopeKey({ workspaceId: "workspace-a", siteId: null, brandId: "brand-a" }),
  );
  assert.deepEqual(scopeTenantQueryArgs("MediaAsset", "create", {
    data: { fileName: "legacy.png" },
  }, "workspace-a"), {
    data: { fileName: "legacy.png", workspaceId: "workspace-a" },
  });

  assert.throws(() => scopeTenantQueryArgs("MediaAsset", "update", {
    where: { id: "asset-a" },
    data: { mediaObjectId: "object-a" },
  }, "workspace-a"), /explicit site and brand scope/);
  assert.throws(() => scopeTenantQueryArgs("MediaAsset", "create", {
    data: { fileName: "asset.png", mediaObject: { connect: { id: "object-a" } } },
  }, "workspace-a"), /scope relations must be changed through scoped scalar writes/);
});

test("tenant media references derive workspace and source identity keys", () => {
  const referenceData = {
    workspaceId: "workspace-b",
    siteId: "site-a",
    brandId: "brand-a",
    scopeKey: "caller-controlled",
    mediaObjectId: "object-a",
    referenceType: "Design",
    referenceId: "design-a",
    referencePath: "$.pages[0].background",
    referenceKey: "caller-controlled",
  };
  const scoped = scopeTenantQueryArgs("MediaObjectReference", "create", {
    data: referenceData,
  }, "workspace-a", "site-a");
  assert.deepEqual(scoped.data, {
    ...referenceData,
    workspaceId: "workspace-a",
    scopeKey: createMediaObjectScopeKey({
      workspaceId: "workspace-a",
      siteId: "site-a",
      brandId: "brand-a",
    }),
    referenceKey: createMediaObjectReferenceKey({
      workspaceId: "workspace-a",
      referenceType: "Design",
      referenceId: "design-a",
      referencePath: "$.pages[0].background",
    }),
    ownerKey: createMediaObjectReferenceOwnerKey({
      workspaceId: "workspace-a",
      referenceType: "Design",
      referenceId: "design-a",
    }),
  });
});

test("media-object reads and writes are constrained to the authorized brand", () => {
  assert.deepEqual(scopeTenantQueryArgs("MediaObject", "findMany", {
    where: { id: "object-a", brandId: "brand-b" },
  }, "workspace-a", null, "brand-a"), {
    where: { id: "object-a", brandId: "brand-a", workspaceId: "workspace-a" },
  });
  assert.deepEqual(scopeTenantQueryArgs("MediaObjectReference", "findMany", {
    where: { workspaceId: "workspace-b" },
  }, "workspace-a", null, null), {
    where: { workspaceId: "workspace-a", brandId: null },
  });
  assert.throws(() => scopeTenantQueryArgs("MediaObject", "create", {
    data: { brandId: "brand-b", siteId: null },
  }, "workspace-a", null, "brand-a"), /outside the authorized brand scope/);

  const scopedCreate = scopeTenantQueryArgs("MediaObject", "create", {
    data: { siteId: null, sha256: "a".repeat(64), mimeType: "image/png", sizeBytes: 10, storageKey: "key" },
  }, "workspace-a", null, "brand-a");
  assert.equal((scopedCreate.data as Record<string, unknown>).brandId, "brand-a");
  assert.equal((scopedCreate.data as Record<string, unknown>).scopeKey,
    createMediaObjectScopeKey({ workspaceId: "workspace-a", siteId: null, brandId: "brand-a" }));
});

test("nested relation writes cannot bypass media-object scope validation", () => {
  assert.throws(() => scopeTenantQueryArgs("Brand", "update", {
    where: { id: "brand-a" },
    data: { mediaObjects: { create: { sha256: "a".repeat(64) } } },
  }, "workspace-a"), /scope relations must be changed through scoped scalar writes/);
  assert.throws(() => scopeTenantQueryArgs("MediaObject", "update", {
    where: { id: "object-a" },
    data: { site: { connect: { siteId: "site-b" } } },
  }, "workspace-a"), /scope relations must be changed through scoped scalar writes/);
  assert.throws(() => scopeTenantQueryArgs("MediaObjectReference", "upsert", {
    where: { id: "reference-a" },
    create: {
      mediaObjectId: "object-a",
      referenceType: "Design",
      referenceId: "design-a",
      referencePath: "$.visual",
    },
    update: { mediaObject: { connect: { id: "object-b" } } },
  }, "workspace-a"), /scope relations must be changed through scoped scalar writes/);
  assert.throws(() => scopeTenantQueryArgs("MediaObject", "update", {
    where: { id: "object-a" },
    data: { scopeKey: "caller-controlled" },
  }, "workspace-a"), /scope and reference identity are immutable/);
  assert.throws(() => scopeTenantQueryArgs("PostTarget", "create", {
    data: {
      postId: "post-a",
      platform: "Instagram",
      mediaAsset: { create: { fileName: "asset.png", mediaObjectId: "object-a" } },
    },
  }, "workspace-a"), /scope relations must be changed through scoped scalar writes/);
  assert.throws(() => scopeTenantQueryArgs("Workspace", "update", {
    where: { id: "workspace-a" },
    data: { mediaAssets: { delete: { id: "asset-a" } } },
  }, "workspace-a"), /scope relations must be changed through scoped scalar writes/);
});

test("linked media assets cannot change site or brand without a validated relation", () => {
  assert.throws(() => scopeTenantQueryArgs("MediaAsset", "update", {
    where: { id: "asset-a" },
    data: { mediaObjectId: { set: "object-a" }, siteId: { set: null } },
  }, "workspace-a"), /scope fields must use validated scalar values/);
  assert.throws(() => scopeTenantQueryArgs("MediaAsset", "update", {
    where: { id: "asset-a" },
    data: { brandId: "brand-b" },
  }, "workspace-a"), /explicit media-object relation/);
  const linkedUpdate = scopeTenantQueryArgs("MediaAsset", "update", {
    where: { id: "asset-a" },
    data: { mediaObjectId: "object-a", siteId: null },
  }, "workspace-a", null, "brand-a");
  assert.equal((linkedUpdate.data as Record<string, unknown>).brandId, "brand-a");
  assert.equal((linkedUpdate.data as Record<string, unknown>).mediaObjectScopeKey,
    createMediaObjectScopeKey({ workspaceId: "workspace-a", siteId: null, brandId: "brand-a" }));
  assert.throws(() => scopeTenantQueryArgs("MediaAsset", "update", {
    where: { id: "asset-a" },
    data: { mediaObjectId: "object-a", siteId: null, brandId: "brand-b" },
  }, "workspace-a", null, "brand-a"), /outside the authorized brand scope/);
});

test("media reference keys identify a workspace-owned document path", () => {
  const reference = {
    workspaceId: "workspace-a",
    referenceType: "Design",
    referenceId: "design-a",
    referencePath: "$.pages[0].background",
  };
  assert.match(createMediaObjectReferenceKey(reference), /^[a-f0-9]{64}$/);
  assert.notEqual(createMediaObjectReferenceKey(reference), createMediaObjectReferenceKey({
    ...reference,
    workspaceId: "workspace-b",
  }));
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
