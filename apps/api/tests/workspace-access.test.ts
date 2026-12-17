import assert from "node:assert/strict";
import test from "node:test";
import {
  canWriteWorkspace,
  isBrandAuthorizedForWorkspace,
  isCreatorWorkspaceExempt,
} from "../src/services/workspace-access.js";

test("the configured super-admin owner gets an expiry exemption only on a root workspace", () => {
  const base = {
    userEmail: " creator@example.com ",
    superAdminEmail: " CREATOR@example.com ",
    role: "OWNER" as const,
    billingWorkspaceId: null,
    workspaceId: "workspace-root",
    creatorWorkspaceId: undefined,
  };
  assert.equal(isCreatorWorkspaceExempt(base), true);
  assert.equal(isCreatorWorkspaceExempt({ ...base, role: "ADMIN" }), false);
  assert.equal(isCreatorWorkspaceExempt({ ...base, billingWorkspaceId: "billing-root" }), false);
  assert.equal(isCreatorWorkspaceExempt({ ...base, userEmail: "customer@example.com" }), false);
});

test("the configured creator root workspace is exempt regardless of its member email", () => {
  const base = {
    userEmail: "workspace-member@example.com",
    superAdminEmail: undefined,
    role: "ADMIN" as const,
    billingWorkspaceId: null,
    workspaceId: "creator-root",
    creatorWorkspaceId: "creator-root",
  };
  assert.equal(isCreatorWorkspaceExempt(base), true);
  assert.equal(isCreatorWorkspaceExempt({ ...base, workspaceId: "customer-root" }), false);
  assert.equal(isCreatorWorkspaceExempt({ ...base, billingWorkspaceId: "billing-root" }), false);
});

test("an exempt creator workspace remains writable after the trial expires", () => {
  const expiredAt = new Date("2026-01-01T00:00:00Z");
  const now = new Date("2026-01-15T00:00:00Z");
  assert.equal(canWriteWorkspace("trialing", expiredAt, true, now), true);
  assert.equal(canWriteWorkspace("trialing", expiredAt, false, now), false);
});

test("a requested brand is authorized only when it belongs to the active workspace", () => {
  assert.equal(isBrandAuthorizedForWorkspace("workspace-a", "brand-a", {
    id: "brand-a",
    workspaceId: "workspace-a",
  }), true);
  assert.equal(isBrandAuthorizedForWorkspace("workspace-a", "brand-a", {
    id: "brand-a",
    workspaceId: "workspace-b",
  }), false);
  assert.equal(isBrandAuthorizedForWorkspace("workspace-a", "brand-a", null), false);
});
