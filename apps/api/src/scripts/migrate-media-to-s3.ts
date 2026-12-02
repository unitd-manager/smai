import { existsSync } from "node:fs";
import { rm, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { centralPrisma, prisma } from "../db.js";
import { closeTenantClients, forEachReadyTenant } from "../services/tenant-db.js";
import {
  fromObjectStorageKey,
  inspectStoredObject,
  isObjectStorageConfigured,
  putStoredFile,
  putStoredObject,
  readObjectPrefix,
  toObjectStorageKey,
} from "../services/object-storage.js";
import { createVideoThumbnail } from "../services/video-renderer.js";

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const renderedRoot = path.resolve(apiRoot, "assets", "rendered");

async function migrateWorkspace(workspaceId: string, apply: boolean) {
  const pending = await prisma.mediaAsset.aggregate({
    where: { workspaceId, fileData: { not: null } },
    _count: { _all: true },
    _sum: { sizeBytes: true },
  });
  const pendingVideos = await prisma.videoRenderJob.count({
    where: { workspaceId, status: "SUCCEEDED", outputKey: { not: null } },
  });
  const totalBytes = pending._sum.sizeBytes ?? 0n;
  console.log(
    `${apply ? "Applying" : "Dry run"} for workspace ${workspaceId}: ${pending._count._all} database-backed media files (${totalBytes} bytes) and up to ${pendingVideos} generated video outputs.`,
  );
  if (!apply) return { media: 0, videos: 0 };

  let migrated = 0;
  while (true) {
    const asset = await prisma.mediaAsset.findFirst({
      where: { workspaceId, fileData: { not: null } },
      orderBy: { createdAt: "asc" },
      select: { id: true, workspaceId: true, fileData: true, storageKey: true, mimeType: true },
    });
    if (!asset) break;
    if (!asset.fileData) continue;

    const bytes = Buffer.from(asset.fileData);
    const objectKey =
      fromObjectStorageKey(asset.storageKey) ?? `workspaces/${asset.workspaceId}/media/${asset.id}`;
    await putStoredObject(objectKey, bytes, asset.mimeType, { workspaceid: asset.workspaceId });

    const stored = await inspectStoredObject(objectKey);
    const prefix = await readObjectPrefix(objectKey);
    const verifiedBytes = bytes.subarray(0, Math.min(bytes.length, 16));
    if (
      stored.workspaceId !== asset.workspaceId ||
      stored.sizeBytes !== bytes.length ||
      stored.mimeType.toLowerCase() !== asset.mimeType.toLowerCase() ||
      !prefix.subarray(0, verifiedBytes.length).equals(verifiedBytes)
    ) {
      throw new Error(
        `Object verification failed for media asset ${asset.id}; its database blob was left intact.`,
      );
    }

    const updated = await prisma.mediaAsset.updateMany({
      where: {
        id: asset.id,
        workspaceId: asset.workspaceId,
        storageKey: asset.storageKey,
        fileData: { not: null },
      },
      data: { storageKey: toObjectStorageKey(objectKey), fileData: null },
    });
    if (updated.count !== 1) {
      throw new Error(`Media asset ${asset.id} changed during backfill; its database blob was left intact.`);
    }
    migrated += 1;
    console.log(`Migrated ${asset.id} (${bytes.length} bytes).`);
  }

  const videos = await prisma.videoRenderJob.findMany({
    where: { workspaceId, status: "SUCCEEDED", outputKey: { not: null } },
    select: { id: true, workspaceId: true, outputKey: true },
  });
  let migratedVideos = 0;
  for (const job of videos) {
    if (!job.outputKey || fromObjectStorageKey(job.outputKey)) continue;
    const originalOutputKey = job.outputKey;
    const relativePath = originalOutputKey.replaceAll("\\", "/");
    const videoPath = path.resolve(renderedRoot, relativePath);
    if (!videoPath.startsWith(`${renderedRoot}${path.sep}`)) {
      throw new Error(`Rendered video path is outside the output directory for job ${job.id}.`);
    }
    if (!existsSync(videoPath)) {
      throw new Error(
        `Rendered video file is missing for job ${job.id}; no database records were changed for this video.`,
      );
    }

    const thumbnailPath = videoPath.replace(/\.mp4$/i, ".jpg");
    if (!existsSync(thumbnailPath)) await createVideoThumbnail(videoPath, thumbnailPath);
    const key = `workspaces/${job.workspaceId}/videos/${job.id}.mp4`;
    await putStoredFile(key, videoPath, "video/mp4", { workspaceid: job.workspaceId });
    await putStoredFile(key.replace(/\.mp4$/i, ".jpg"), thumbnailPath, "image/jpeg", {
      workspaceid: job.workspaceId,
    });
    const [videoObject, thumbnailObject] = await Promise.all([
      inspectStoredObject(key),
      inspectStoredObject(key.replace(/\.mp4$/i, ".jpg")),
    ]);
    const videoSize = (await stat(videoPath)).size;
    const thumbnailSize = (await stat(thumbnailPath)).size;
    if (
      videoObject.workspaceId !== job.workspaceId ||
      videoObject.sizeBytes !== videoSize ||
      thumbnailObject.workspaceId !== job.workspaceId ||
      thumbnailObject.sizeBytes !== thumbnailSize
    ) {
      throw new Error(`Object verification failed for rendered video job ${job.id}; local files were kept.`);
    }

    const storageKey = toObjectStorageKey(key);
    await prisma.$transaction(async (tx) => {
      const updatedJob = await tx.videoRenderJob.updateMany({
        where: {
          id: job.id,
          workspaceId: job.workspaceId,
          status: "SUCCEEDED",
          outputKey: originalOutputKey,
        },
        data: { outputKey: storageKey },
      });
      if (updatedJob.count !== 1) throw new Error(`Video job ${job.id} changed during backfill.`);
      await tx.mediaAsset.updateMany({
        where: {
          workspaceId: job.workspaceId,
          storageKey: originalOutputKey,
          metadata: { path: "$.jobId", equals: job.id },
        },
        data: { storageKey },
      });
    });
    await Promise.all([rm(videoPath, { force: true }), rm(thumbnailPath, { force: true })]);
    migratedVideos += 1;
    console.log(`Migrated video job ${job.id} (${videoSize} bytes).`);
  }

  return { media: migrated, videos: migratedVideos };
}

async function main() {
  if (!isObjectStorageConfigured()) {
    throw new Error("Configure S3_BUCKET and S3_REGION before running the media backfill.");
  }

  const apply = process.argv.includes("--apply");
  let migratedMedia = 0;
  let migratedVideos = 0;
  await forEachReadyTenant(async (workspaceId) => {
    const result = await migrateWorkspace(workspaceId, apply);
    migratedMedia += result.media;
    migratedVideos += result.videos;
  });

  if (apply) {
    console.log(
      `Backfill complete: ${migratedMedia} media files and ${migratedVideos} generated videos moved to object storage.`,
    );
  } else {
    console.log("No data changed. Add --apply to copy, verify, then clear the database blobs.");
  }
}

main()
  .catch((error: unknown) => {
    console.error("Media backfill failed. No unverified database blob was cleared.", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeTenantClients();
    await centralPrisma.$disconnect();
  });
