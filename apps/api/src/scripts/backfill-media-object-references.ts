import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, type FileHandle } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { Prisma } from "@prisma/client";
import { centralPrisma, prisma } from "../db.js";
import { closeTenantClients, forEachReadyTenant } from "../services/tenant-db.js";
import { createMediaObjectReferenceOwnerKey } from "../services/media-object-scope.js";
import { externalizeEmbeddedMedia, registerMediaObject, syncMediaObjectReferences } from "../services/media-object-storage.js";

const apply = process.argv.includes("--apply");
const workspaceFilter = process.argv.find((argument) => argument.startsWith("--workspace-id="))?.slice("--workspace-id=".length);
const reportPathArgument = process.argv.find((argument) => argument.startsWith("--report-path="))?.slice("--report-path=".length);
const batchSize = 1;
const maxRecordBytes = 64 * 1024 * 1024;
const runId = randomUUID();
let reportFile: FileHandle | undefined;
let runFailed = false;

async function writeReport(record: Record<string, unknown>) {
  if (!reportFile) return;
  await reportFile.writeFile(`${JSON.stringify({ runId, recordedAt: new Date().toISOString(), ...record })}\n`);
  await reportFile.sync();
}

async function syncRecord(
  workspaceId: string,
  siteId: string | null,
  brandId: string | null,
  referenceType: string,
  referenceId: string,
  value: unknown,
) {
  if (!apply) return [];
  return prisma.$transaction(async (tx) => {
    const migratedValue = await externalizeEmbeddedMedia(
      value,
      { workspaceId, siteId, brandId },
      tx,
    );
    await syncMediaObjectReferences(tx, {
      workspaceId,
      referenceType,
      referenceId,
      value: migratedValue,
    });
    const references = await tx.mediaObjectReference.findMany({
      where: {
        ownerKey: createMediaObjectReferenceOwnerKey({ workspaceId, referenceType, referenceId }),
      },
      select: {
        mediaObject: {
          select: {
            id: true,
            sha256: true,
            sizeBytes: true,
            status: true,
            verifiedAt: true,
          },
        },
      },
    });
    const objects = [...new Map(references.map(({ mediaObject }) => [mediaObject.id, mediaObject])).values()];
    if (objects.some((object) => object.status !== "READY" || !object.verifiedAt)) {
      throw new Error(`${referenceType} ${referenceId} references an object without durable verification metadata.`);
    }
    return objects.map((object) => ({
      id: object.id,
      sha256: object.sha256,
      sizeBytes: object.sizeBytes.toString(),
      verifiedAt: object.verifiedAt?.toISOString() ?? null,
    }));
  });
}

async function backfillWorkspace(workspaceId: string) {
  let processed = 0;
  let cursor: string | undefined;

  while (true) {
    const assets = await prisma.mediaAsset.findMany({
      where: { workspaceId, fileData: { not: null }, mediaObjectId: null, ...(cursor ? { id: { gt: cursor } } : {}) },
      orderBy: { id: "asc" },
      take: batchSize,
      select: { id: true, workspaceId: true, siteId: true, brandId: true, mimeType: true, sizeBytes: true },
    });
    if (!assets.length) break;
    for (const asset of assets) {
      if (apply && asset.sizeBytes > BigInt(maxRecordBytes)) {
        throw new Error(`Media asset ${asset.id} exceeds the ${maxRecordBytes}-byte per-record memory limit; original data was retained.`);
      }
      if (apply) {
        const source = await prisma.mediaAsset.findFirst({
          where: { id: asset.id, workspaceId, fileData: { not: null }, mediaObjectId: null },
          select: { fileData: true },
        });
        if (!source?.fileData) {
          await writeReport({
            workspaceId,
            recordType: "MediaAsset",
            recordId: asset.id,
            event: "record-skipped",
            reason: "Source changed or already has a media-object relation.",
          });
          processed += 1;
          continue;
        }
        const bytes = source.fileData;
        if (bytes.byteLength > maxRecordBytes || bytes.byteLength !== Number(asset.sizeBytes)) {
          throw new Error(`Media asset ${asset.id} changed or exceeded the per-record memory limit; original data was retained.`);
        }
        const verifiedObject = await prisma.$transaction(async (tx) => {
          const mediaObject = await registerMediaObject({
            workspaceId: asset.workspaceId,
            siteId: asset.siteId,
            brandId: asset.brandId,
            bytes,
            mimeType: asset.mimeType,
            sizeBytes: bytes.byteLength,
            sha256: createHash("sha256").update(bytes).digest("hex"),
          }, tx);
          const updated = await tx.mediaAsset.updateMany({
            where: { id: asset.id, workspaceId, mediaObjectId: null, fileData: { not: null } },
            data: {
              mediaObjectId: mediaObject.id,
              mediaObjectScopeKey: mediaObject.scopeKey,
            },
          });
          if (updated.count !== 1) {
            const current = await tx.mediaAsset.findFirst({
              where: { id: asset.id, workspaceId },
              select: { mediaObjectId: true, mediaObjectScopeKey: true },
            });
            if (current?.mediaObjectId !== mediaObject.id || current.mediaObjectScopeKey !== mediaObject.scopeKey) {
              throw new Error(`Media asset ${asset.id} changed during backfill; its original fileData was retained.`);
            }
          }
          const persisted = await tx.mediaObject.findUniqueOrThrow({
            where: { id: mediaObject.id },
            select: { id: true, sha256: true, sizeBytes: true, status: true, verifiedAt: true },
          });
          if (persisted.status !== "READY" || !persisted.verifiedAt ||
              persisted.sizeBytes !== BigInt(bytes.byteLength) ||
              persisted.sha256 !== createHash("sha256").update(bytes).digest("hex")) {
            throw new Error(`Media asset ${asset.id} failed persisted object verification; its original fileData was retained.`);
          }
          return {
            id: persisted.id,
            sha256: persisted.sha256,
            sizeBytes: persisted.sizeBytes.toString(),
            verifiedAt: persisted.verifiedAt.toISOString(),
          };
        });
        await writeReport({
          workspaceId,
          recordType: "MediaAsset",
          recordId: asset.id,
          verifiedObjects: [verifiedObject],
          originalFileDataRetained: true,
        });
      }
      processed += 1;
    }
    cursor = assets[assets.length - 1]?.id;
  }

  cursor = undefined;
  while (true) {
    const designs: Array<{
      id: string;
      siteId: string | null;
      brandId: string | null;
      designJson: Prisma.JsonValue | null;
      previewUrl: string | null;
    }> = await prisma.design.findMany({
      where: { workspaceId, ...(cursor ? { id: { gt: cursor } } : {}) },
      orderBy: { id: "asc" },
      take: batchSize,
      select: { id: true, siteId: true, brandId: true, designJson: true, previewUrl: true },
    });
    if (!designs.length) break;
    for (const design of designs) {
      const verifiedObjects = await syncRecord(workspaceId, design.siteId, design.brandId, "Design", design.id, {
        designJson: design.designJson,
        previewUrl: design.previewUrl,
      });
      await writeReport({ workspaceId, recordType: "Design", recordId: design.id, verifiedObjects });
      processed += 1;
    }
    cursor = designs[designs.length - 1]?.id;
  }

  cursor = undefined;
  while (true) {
    const versions: Array<{
      id: string;
      siteId: string | null;
      snapshot: Prisma.JsonValue;
      design: { brandId: string | null } | null;
      generatedContent: { brandId: string | null } | null;
    }> = await prisma.contentVersion.findMany({
      where: { workspaceId, ...(cursor ? { id: { gt: cursor } } : {}) },
      orderBy: { id: "asc" },
      take: batchSize,
      select: {
        id: true,
        siteId: true,
        snapshot: true,
        design: { select: { brandId: true } },
        generatedContent: { select: { brandId: true } },
      },
    });
    if (!versions.length) break;
    for (const version of versions) {
      const verifiedObjects = await syncRecord(
        workspaceId,
        version.siteId,
        version.design?.brandId ?? version.generatedContent?.brandId ?? null,
        "ContentVersion",
        version.id,
        version.snapshot,
      );
      await writeReport({ workspaceId, recordType: "ContentVersion", recordId: version.id, verifiedObjects });
      processed += 1;
    }
    cursor = versions[versions.length - 1]?.id;
  }

  cursor = undefined;
  while (true) {
    const targets: Array<{
      id: string;
      siteId: string | null;
      media: Prisma.JsonValue | null;
      post: { brandId: string };
    }> = await prisma.postTarget.findMany({
      where: { workspaceId, ...(cursor ? { id: { gt: cursor } } : {}) },
      orderBy: { id: "asc" },
      take: batchSize,
      select: { id: true, siteId: true, media: true, post: { select: { brandId: true } } },
    });
    if (!targets.length) break;
    for (const target of targets) {
      const verifiedObjects = await syncRecord(workspaceId, target.siteId, target.post.brandId, "PostTarget", target.id, target.media);
      await writeReport({ workspaceId, recordType: "PostTarget", recordId: target.id, verifiedObjects });
      processed += 1;
    }
    cursor = targets[targets.length - 1]?.id;
  }

  cursor = undefined;
  while (true) {
    const content: Array<{
      id: string;
      siteId: string | null;
      brandId: string | null;
      contentJson: Prisma.JsonValue;
    }> = await prisma.generatedContent.findMany({
      where: { workspaceId, ...(cursor ? { id: { gt: cursor } } : {}) },
      orderBy: { id: "asc" },
      take: batchSize,
      select: { id: true, siteId: true, brandId: true, contentJson: true },
    });
    if (!content.length) break;
    for (const item of content) {
      const verifiedObjects = await syncRecord(workspaceId, item.siteId, item.brandId, "GeneratedContent", item.id, item.contentJson);
      await writeReport({ workspaceId, recordType: "GeneratedContent", recordId: item.id, verifiedObjects });
      processed += 1;
    }
    cursor = content[content.length - 1]?.id;
  }

  cursor = undefined;
  while (true) {
    const jobs: Array<{
      id: string;
      siteId: string | null;
      brandId: string | null;
      inputJson: Prisma.JsonValue;
      outputKey: string | null;
    }> = await prisma.videoRenderJob.findMany({
      where: { workspaceId, ...(cursor ? { id: { gt: cursor } } : {}) },
      orderBy: { id: "asc" },
      take: batchSize,
      select: { id: true, siteId: true, brandId: true, inputJson: true, outputKey: true },
    });
    if (!jobs.length) break;
    for (const job of jobs) {
      const verifiedObjects = await syncRecord(workspaceId, job.siteId, job.brandId, "VideoRenderJob", job.id, {
        inputJson: job.inputJson,
        ...(job.outputKey ? { output: { storageKey: job.outputKey } } : {}),
      });
      await writeReport({ workspaceId, recordType: "VideoRenderJob", recordId: job.id, verifiedObjects });
      processed += 1;
    }
    cursor = jobs[jobs.length - 1]?.id;
  }

  cursor = undefined;
  while (true) {
    const approvals: Array<{
      id: string;
      post: { siteId: string | null; brandId: string; targets: Array<{ media: Prisma.JsonValue | null }> };
    }> = await prisma.approval.findMany({
      where: { workspaceId, ...(cursor ? { id: { gt: cursor } } : {}) },
      orderBy: { id: "asc" },
      take: batchSize,
      select: {
        id: true,
        post: {
          select: {
            siteId: true,
            brandId: true,
            targets: { select: { media: true } },
          },
        },
      },
    });
    if (!approvals.length) break;
    for (const approval of approvals) {
      const verifiedObjects = await syncRecord(
        workspaceId,
        approval.post.siteId,
        approval.post.brandId,
        "Approval",
        approval.id,
        approval.post.targets.map(({ media }) => media),
      );
      await writeReport({ workspaceId, recordType: "Approval", recordId: approval.id, verifiedObjects });
      processed += 1;
    }
    cursor = approvals[approvals.length - 1]?.id;
  }

  cursor = undefined;
  while (true) {
    const kits: Array<{ id: string; brandId: string; logoUrl: string | null }> = await prisma.brandKit.findMany({
      where: { workspaceId, ...(cursor ? { id: { gt: cursor } } : {}) },
      orderBy: { id: "asc" },
      take: batchSize,
      select: { id: true, brandId: true, logoUrl: true },
    });
    if (!kits.length) break;
    for (const kit of kits) {
      const verifiedObjects = await syncRecord(workspaceId, null, kit.brandId, "BrandKit", kit.id, kit.logoUrl);
      await writeReport({ workspaceId, recordType: "BrandKit", recordId: kit.id, verifiedObjects });
      processed += 1;
    }
    cursor = kits[kits.length - 1]?.id;
  }
  console.log(`${apply ? "Prepared references for" : "Would inspect"} workspace ${workspaceId}: ${processed} records.`);
}

async function main() {
  if (apply) {
    if (!reportPathArgument || !isAbsolute(reportPathArgument)) {
      throw new Error("Applying the backfill requires an absolute --report-path=<path> for durable verification results.");
    }
    const reportPath = resolve(reportPathArgument);
    await mkdir(dirname(reportPath), { recursive: true });
    reportFile = await open(reportPath, "a");
    await writeReport({ event: "run-started", mode: "apply" });
  }
  let workspaces = 0;
  await forEachReadyTenant(async (workspaceId) => {
    if (workspaceFilter && workspaceFilter !== workspaceId) return;
    workspaces += 1;
    await backfillWorkspace(workspaceId);
  });
  if (workspaceFilter && workspaces === 0) {
    throw new Error(`No ready tenant workspace matched "${workspaceFilter}".`);
  }
  await writeReport({ event: "run-completed", mode: apply ? "apply" : "dry-run", workspaces });
  console.log(apply
    ? `Backfill complete across ${workspaces} tenant workspaces. Source JSON and MediaAsset.fileData/storageKey were not changed. Verification results are in the requested report file.`
    : `Dry run complete across ${workspaces} tenant workspaces. Add --apply to copy supported media and prepare references; source data remains unchanged.`);
}

main()
  .catch((error: unknown) => {
    runFailed = true;
    console.error("Media-object backfill stopped. Original media fields were not cleared or deleted.", error);
    return writeReport({ event: "run-failed", errorType: error instanceof Error ? error.name : "UnknownError" })
      .catch((reportError: unknown) => {
        console.error("The durable backfill report could not record the failure.", reportError);
      });
  })
  .finally(async () => {
    if (runFailed) process.exitCode = 1;
    await reportFile?.close();
    await closeTenantClients();
    await centralPrisma.$disconnect();
  });
