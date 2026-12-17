import { Prisma } from "@prisma/client";
import { syncMediaObjectReferences } from "./media-object-storage.js";

type VersionMetadata = {
  workspaceId: string;
  createdById: string;
  snapshot: Prisma.InputJsonValue;
  note: string;
};

export async function recordGeneratedContentVersion(
  tx: Prisma.TransactionClient,
  input: VersionMetadata & { generatedContentId: string },
) {
  const latest = await tx.contentVersion.aggregate({
    where: { workspaceId: input.workspaceId, generatedContentId: input.generatedContentId },
    _max: { version: true },
  });
  const version = await tx.contentVersion.create({
    data: {
      ...input,
      version: (latest._max.version ?? 0) + 1,
    },
    select: { id: true, version: true, note: true, createdAt: true },
  });
  await syncMediaObjectReferences(tx, {
    workspaceId: input.workspaceId,
    referenceType: "ContentVersion",
    referenceId: version.id,
    value: input.snapshot,
  });
  return version;
}

export async function recordDesignVersion(
  tx: Prisma.TransactionClient,
  input: VersionMetadata & { designId: string },
) {
  const latest = await tx.contentVersion.aggregate({
    where: { workspaceId: input.workspaceId, designId: input.designId },
    _max: { version: true },
  });
  const version = await tx.contentVersion.create({
    data: {
      ...input,
      version: (latest._max.version ?? 0) + 1,
    },
    select: { id: true, version: true, note: true, createdAt: true },
  });
  await syncMediaObjectReferences(tx, {
    workspaceId: input.workspaceId,
    referenceType: "ContentVersion",
    referenceId: version.id,
    value: input.snapshot,
  });
  return version;
}
