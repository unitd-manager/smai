import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { registerMediaObject, syncMediaObjectReferences } from "../src/services/media-object-storage.js";
import { mediaObjectMatchesAccessScope } from "../src/services/media-object-scope.js";

test("media-object registration reuses hashes only inside the same workspace, site, and brand scope", async () => {
  const rows: Array<Record<string, unknown>> = [];
  const client = {
    mediaAsset: { findFirst: async () => null },
    mediaObject: {
      findFirst: async ({ where }: { where: { workspaceId: string; scopeKey: string; sha256: string } }) =>
        rows.find((row) =>
          row.workspaceId === where.workspaceId &&
          row.scopeKey === where.scopeKey &&
          row.sha256 === where.sha256 &&
          row.status === "READY" &&
          row.deletedAt === null,
        ) ?? null,
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const row = { deletedAt: null, ...data, id: `media-object-${rows.length}` };
        rows.push(row);
        return row;
      },
    },
  } as unknown as NonNullable<Parameters<typeof registerMediaObject>[1]>;
  const bytes = Buffer.from("same bytes");
  const input = {
    workspaceId: "workspace-a",
    siteId: "site-a",
    brandId: "brand-a",
    storageKey: "local://media/test-object",
    mimeType: "image/png",
    sizeBytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };

  const first = await registerMediaObject(input, client);
  const sameScope = await registerMediaObject(input, client);
  const otherSite = await registerMediaObject({ ...input, siteId: "site-b" }, client);
  const otherBrand = await registerMediaObject({ ...input, brandId: "brand-b" }, client);

  assert.equal(first.reused, false);
  assert.equal(sameScope.id, first.id);
  assert.equal(sameScope.reused, true);
  assert.notEqual(otherSite.id, first.id);
  assert.notEqual(otherBrand.id, first.id);
  assert.equal(rows.length, 3);
});

test("media-object reads require exact workspace, site, and brand scope including null brand", () => {
  const object = { workspaceId: "workspace-a", siteId: "site-a", brandId: null };
  assert.equal(mediaObjectMatchesAccessScope(object, object), true);
  assert.equal(mediaObjectMatchesAccessScope(object, { ...object, brandId: "brand-a" }), false);
  assert.equal(mediaObjectMatchesAccessScope(object, { ...object, siteId: null }), false);
  assert.equal(mediaObjectMatchesAccessScope(object, { ...object, workspaceId: "workspace-b" }), false);
  assert.equal(mediaObjectMatchesAccessScope(
    { workspaceId: "workspace-a", siteId: null, brandId: "brand-a" },
    { workspaceId: "workspace-a", siteId: "site-a", brandId: "brand-a" },
  ), true);
  assert.equal(mediaObjectMatchesAccessScope(
    { workspaceId: "workspace-a", siteId: null, brandId: null },
    { workspaceId: "workspace-a", siteId: "site-a", brandId: "brand-a" },
  ), false);
});

test("reference synchronization rejects wrong-brand and unbranded objects before writing references", async () => {
  const owner = { siteId: "site-a", brandId: "brand-a" };
  const writeableClient = (mediaObject: Record<string, unknown>) => {
    let writes = 0;
    const client = {
      design: { findFirst: async () => owner },
      mediaAsset: { findMany: async () => [] },
      mediaObject: { findMany: async () => [mediaObject] },
      mediaObjectReference: {
        deleteMany: async () => { writes += 1; },
        createMany: async () => { writes += 1; },
      },
    } as unknown as Parameters<typeof syncMediaObjectReferences>[0];
    return { client, writes: () => writes };
  };
  const input = {
    workspaceId: "workspace-a",
    referenceType: "Design",
    referenceId: "design-a",
    value: { image: "media-object://object-a" },
  };
  const wrongBrand = writeableClient({
    id: "object-a",
    workspaceId: "workspace-a",
    siteId: "site-a",
    brandId: "brand-b",
    scopeKey: "scope-a",
  });
  await assert.rejects(syncMediaObjectReferences(wrongBrand.client, input), /does not match its owner's site and brand scope/);
  assert.equal(wrongBrand.writes(), 0);

  const unbranded = writeableClient({
    id: "object-a",
    workspaceId: "workspace-a",
    siteId: "site-a",
    brandId: null,
    scopeKey: "scope-a",
  });
  await assert.rejects(syncMediaObjectReferences(unbranded.client, input), /does not match its owner's site and brand scope/);
  assert.equal(unbranded.writes(), 0);

  const workspaceSiteObject = writeableClient({
    id: "object-a",
    workspaceId: "workspace-a",
    siteId: null,
    brandId: "brand-a",
    scopeKey: "scope-a",
  });
  await syncMediaObjectReferences(workspaceSiteObject.client, input);
  assert.equal(workspaceSiteObject.writes(), 2);
});
