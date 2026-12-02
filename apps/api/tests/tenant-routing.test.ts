import assert from "node:assert/strict";
import test from "node:test";
import { tenantDatabaseContext } from "../src/database-context.js";
import { centralPrisma, prisma } from "../src/db.js";

test("tenant models cannot be accessed without workspace context", () => {
  assert.throws(() => prisma.brand, /Workspace database context is required/);
});

test("tenant models use the workspace-scoped client while central models remain available", () => {
  const tenantBrandDelegate = { findMany: "tenant-brand-delegate" };
  tenantDatabaseContext.run(
    { workspaceId: "workspace-a", client: { brand: tenantBrandDelegate } },
    () => {
      assert.equal(prisma.brand, tenantBrandDelegate);
      assert.equal(prisma.user, centralPrisma.user);
    },
  );
});
