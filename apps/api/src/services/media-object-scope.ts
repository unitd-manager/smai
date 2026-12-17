import { createHash } from "node:crypto";

export type MediaObjectScope = {
  workspaceId: string;
  siteId: string | null;
  brandId: string | null;
};

export function createMediaObjectScopeKey(scope: MediaObjectScope): string {
  if (!scope.workspaceId.trim()) throw new Error("A workspace is required for media scope.");
  if (scope.siteId !== null && !scope.siteId.trim()) throw new Error("Site scope must be a non-empty ID or null.");
  if (scope.brandId !== null && !scope.brandId.trim()) throw new Error("Brand scope must be a non-empty ID or null.");

  return createHash("sha256")
    .update(JSON.stringify([scope.workspaceId, scope.siteId, scope.brandId]))
    .digest("hex");
}

export function mediaObjectMatchesAccessScope(
  object: MediaObjectScope,
  requested: MediaObjectScope,
): boolean {
  return object.workspaceId === requested.workspaceId &&
    (object.siteId === null || object.siteId === requested.siteId) &&
    object.brandId === requested.brandId;
}

export function createMediaObjectReferenceKey(reference: {
  workspaceId: string;
  referenceType: string;
  referenceId: string;
  referencePath: string;
}): string {
  if (!reference.workspaceId.trim()) throw new Error("A workspace is required for a media reference.");
  if (!reference.referenceType.trim()) throw new Error("A reference type is required for a media reference.");
  if (!reference.referenceId.trim()) throw new Error("A reference ID is required for a media reference.");

  return createHash("sha256")
    .update(JSON.stringify([
      reference.workspaceId,
      reference.referenceType,
      reference.referenceId,
      reference.referencePath,
    ]))
    .digest("hex");
}

export function createMediaObjectReferenceOwnerKey(reference: {
  workspaceId: string;
  referenceType: string;
  referenceId: string;
}): string {
  if (!reference.workspaceId.trim()) throw new Error("A workspace is required for a media reference.");
  if (!reference.referenceType.trim()) throw new Error("A reference type is required for a media reference.");
  if (!reference.referenceId.trim()) throw new Error("A reference ID is required for a media reference.");

  return createHash("sha256")
    .update(JSON.stringify([reference.workspaceId, reference.referenceType, reference.referenceId]))
    .digest("hex");
}
