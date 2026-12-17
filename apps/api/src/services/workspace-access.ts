import type { MembershipRole } from "@prisma/client";

export function isCreatorWorkspaceExempt(input: {
  userEmail: string;
  superAdminEmail: string | undefined;
  role: MembershipRole;
  billingWorkspaceId: string | null;
  workspaceId: string;
  creatorWorkspaceId: string | undefined;
}) {
  const superAdminEmail = input.superAdminEmail?.trim();
  const creatorWorkspaceId = input.creatorWorkspaceId?.trim();
  const isConfiguredCreatorWorkspace = Boolean(creatorWorkspaceId) &&
    input.workspaceId === creatorWorkspaceId &&
    input.billingWorkspaceId === null;
  const isConfiguredSuperAdminOwner = Boolean(superAdminEmail) &&
    input.role === "OWNER" &&
    input.billingWorkspaceId === null &&
    input.userEmail.trim().toLowerCase() === superAdminEmail?.toLowerCase();
  return isConfiguredCreatorWorkspace || isConfiguredSuperAdminOwner;
}

export function canWriteWorkspace(
  subscriptionStatus: string | null,
  trialEndsAt: Date,
  trialExempt = false,
  now = new Date(),
) {
  return trialExempt ||
    subscriptionStatus === "active" ||
    (subscriptionStatus === "trialing" && trialEndsAt > now);
}

export function isBrandAuthorizedForWorkspace(
  workspaceId: string,
  requestedBrandId: string,
  brand: { id: string; workspaceId: string } | null,
) {
  return brand?.id === requestedBrandId && brand.workspaceId === workspaceId;
}
