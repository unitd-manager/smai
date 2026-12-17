import { randomUUID } from "node:crypto";
import { mkdir, open, type FileHandle } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { Prisma } from "@prisma/client";
import { centralPrisma, prisma } from "../db.js";
import { closeTenantClients, forEachReadyTenant } from "../services/tenant-db.js";
import { resolveMediaObjectUris } from "../services/media-object-storage.js";

const apply = process.argv.includes("--apply");
const workspaceFilter = process.argv.find((argument) => argument.startsWith("--workspace-id="))?.slice("--workspace-id=".length);
const reportPathArgument = process.argv.find((argument) => argument.startsWith("--report-path="))?.slice("--report-path=".length);
const runId = randomUUID();
let reportFile: FileHandle | undefined;
let runFailed = false;

async function writeReport(record: Record<string, unknown>) {
  if (!reportFile) return;
  await reportFile.writeFile(`${JSON.stringify({ runId, recordedAt: new Date().toISOString(), ...record })}\n`);
  await reportFile.sync();
}

function containsMediaObjectUri(value: unknown): boolean {
  if (typeof value === "string") return /media-object:\/\/[A-Za-z0-9_-]+/.test(value);
  if (Array.isArray(value)) return value.some(containsMediaObjectUri);
  if (value && typeof value === "object") return Object.values(value).some(containsMediaObjectUri);
  return false;
}

function findMediaObjectIds(value: unknown, found = new Set<string>()): string[] {
  if (typeof value === "string") {
    const id = /^media-object:\/\/([A-Za-z0-9_-]+)$/.exec(value)?.[1];
    if (id) found.add(id);
  } else if (Array.isArray(value)) {
    for (const item of value) findMediaObjectIds(item, found);
  } else if (value && typeof value === "object") {
    for (const item of Object.values(value)) findMediaObjectIds(item, found);
  }
  return [...found];
}

async function restoreValue(
  value: unknown,
  workspaceId: string,
  scope: { siteId: string | null; brandId: string | null },
) {
  const ids = findMediaObjectIds(value);
  if (ids.length) {
    const objects = await prisma.mediaObject.findMany({
      where: {
        workspaceId,
        id: { in: ids },
        ...(scope.siteId ? { OR: [{ siteId: scope.siteId }, { siteId: null }] } : { siteId: null }),
        brandId: scope.brandId,
        status: "READY",
        deletedAt: null,
      },
      select: { id: true, sizeBytes: true },
    });
    if (objects.length !== ids.length) {
      throw new Error("Rollback found a media object outside the record's workspace, site, or brand scope.");
    }
    const totalBytes = objects.reduce((total, object) => total + object.sizeBytes, 0n);
    if (totalBytes > BigInt(64 * 1024 * 1024)) {
      throw new Error("Rollback record exceeds the 64 MiB per-record memory limit; original fields were retained.");
    }
  }
  return resolveMediaObjectUris(value, workspaceId, "data", scope);
}

async function restoreReference(reference: {
  workspaceId: string;
  referenceType: string;
  referenceId: string;
}) {
  const { workspaceId, referenceType, referenceId } = reference;
  if (referenceType === "Design") {
    const row = await prisma.design.findFirst({
      where: { id: referenceId, workspaceId },
      select: { id: true, siteId: true, brandId: true, designJson: true, previewUrl: true },
    });
    if (!row || !containsMediaObjectUri({ designJson: row.designJson, previewUrl: row.previewUrl })) return "unchanged";
    if (!apply) return "would-restore";
    const restored = await restoreValue(
      { designJson: row.designJson, previewUrl: row.previewUrl },
      workspaceId,
      { siteId: row.siteId, brandId: row.brandId },
    ) as { designJson: Prisma.JsonValue | null; previewUrl: string | null };
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM Design WHERE id = ${row.id} AND workspaceId = ${workspaceId} FOR UPDATE`;
      const current = await tx.design.findFirst({
        where: { id: row.id, workspaceId },
        select: { designJson: true, previewUrl: true },
      });
      if (!current || JSON.stringify(current) !== JSON.stringify({ designJson: row.designJson, previewUrl: row.previewUrl })) {
        throw new Error(`Design ${row.id} changed during rollback preparation.`);
      }
      await tx.design.update({
        where: { id: row.id },
        data: { designJson: restored.designJson as Prisma.InputJsonValue, previewUrl: restored.previewUrl },
      });
    });
    return "restored";
  }

  if (referenceType === "ContentVersion") {
    const row = await prisma.contentVersion.findFirst({
      where: { id: referenceId, workspaceId },
      select: {
        id: true,
        siteId: true,
        snapshot: true,
        design: { select: { siteId: true, brandId: true } },
        generatedContent: { select: { siteId: true, brandId: true } },
      },
    });
    if (!row || !containsMediaObjectUri(row.snapshot)) return "unchanged";
    if (!apply) return "would-restore";
    const restored = await restoreValue(row.snapshot, workspaceId, {
      siteId: row.siteId ?? row.design?.siteId ?? row.generatedContent?.siteId ?? null,
      brandId: row.design?.brandId ?? row.generatedContent?.brandId ?? null,
    });
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM ContentVersion WHERE id = ${row.id} AND workspaceId = ${workspaceId} FOR UPDATE`;
      const current = await tx.contentVersion.findFirst({ where: { id: row.id, workspaceId }, select: { snapshot: true } });
      if (!current || JSON.stringify(current.snapshot) !== JSON.stringify(row.snapshot)) {
        throw new Error(`Content version ${row.id} changed during rollback preparation.`);
      }
      await tx.contentVersion.update({
        where: { id: row.id },
        data: { snapshot: restored as Prisma.InputJsonValue },
      });
    });
    return "restored";
  }

  if (referenceType === "GeneratedContent") {
    const row = await prisma.generatedContent.findFirst({
      where: { id: referenceId, workspaceId },
      select: { id: true, siteId: true, brandId: true, contentJson: true },
    });
    if (!row || !containsMediaObjectUri(row.contentJson)) return "unchanged";
    if (!apply) return "would-restore";
    const restored = await restoreValue(row.contentJson, workspaceId, {
      siteId: row.siteId,
      brandId: row.brandId,
    });
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM GeneratedContent WHERE id = ${row.id} AND workspaceId = ${workspaceId} FOR UPDATE`;
      const current = await tx.generatedContent.findFirst({ where: { id: row.id, workspaceId }, select: { contentJson: true } });
      if (!current || JSON.stringify(current.contentJson) !== JSON.stringify(row.contentJson)) {
        throw new Error(`Generated content ${row.id} changed during rollback preparation.`);
      }
      await tx.generatedContent.update({
        where: { id: row.id },
        data: { contentJson: restored as Prisma.InputJsonValue },
      });
    });
    return "restored";
  }

  if (referenceType === "PostTarget") {
    const row = await prisma.postTarget.findFirst({
      where: { id: referenceId, workspaceId },
      select: { id: true, siteId: true, media: true, post: { select: { brandId: true } } },
    });
    if (!row || !containsMediaObjectUri(row.media)) return "unchanged";
    if (!apply) return "would-restore";
    const restored = await restoreValue(row.media, workspaceId, {
      siteId: row.siteId,
      brandId: row.post.brandId,
    });
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM PostTarget WHERE id = ${row.id} AND workspaceId = ${workspaceId} FOR UPDATE`;
      const current = await tx.postTarget.findFirst({ where: { id: row.id, workspaceId }, select: { media: true } });
      if (!current || JSON.stringify(current.media) !== JSON.stringify(row.media)) {
        throw new Error(`Post target ${row.id} changed during rollback preparation.`);
      }
      await tx.postTarget.update({
        where: { id: row.id },
        data: { media: restored as Prisma.InputJsonValue },
      });
    });
    return "restored";
  }

  if (referenceType === "VideoRenderJob") {
    const row = await prisma.videoRenderJob.findFirst({
      where: { id: referenceId, workspaceId },
      select: { id: true, siteId: true, brandId: true, inputJson: true },
    });
    if (!row || !containsMediaObjectUri(row.inputJson)) return "unchanged";
    if (!apply) return "would-restore";
    const restored = await restoreValue(row.inputJson, workspaceId, {
      siteId: row.siteId,
      brandId: row.brandId,
    });
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM VideoRenderJob WHERE id = ${row.id} AND workspaceId = ${workspaceId} FOR UPDATE`;
      const current = await tx.videoRenderJob.findFirst({ where: { id: row.id, workspaceId }, select: { inputJson: true } });
      if (!current || JSON.stringify(current.inputJson) !== JSON.stringify(row.inputJson)) {
        throw new Error(`Video job ${row.id} changed during rollback preparation.`);
      }
      await tx.videoRenderJob.update({
        where: { id: row.id },
        data: { inputJson: restored as Prisma.InputJsonValue },
      });
    });
    return "restored";
  }

  if (referenceType === "BrandKit") {
    const row = await prisma.brandKit.findFirst({
      where: { id: referenceId, workspaceId },
      select: { id: true, brandId: true, logoUrl: true },
    });
    if (!row || !containsMediaObjectUri(row.logoUrl)) return "unchanged";
    if (!apply) return "would-restore";
    const restored = await restoreValue(row.logoUrl, workspaceId, {
      siteId: null,
      brandId: row.brandId,
    });
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM BrandKit WHERE id = ${row.id} FOR UPDATE`;
      const current = await tx.brandKit.findFirst({ where: { id: row.id, workspaceId }, select: { logoUrl: true } });
      if (!current || current.logoUrl !== row.logoUrl) {
        throw new Error(`Brand kit ${row.id} changed during rollback preparation.`);
      }
      await tx.brandKit.update({
        where: { id: row.id },
        data: { logoUrl: typeof restored === "string" ? restored : null },
      });
    });
    return "restored";
  }

  return referenceType === "Approval" ? "derived-reference" : "unsupported-reference";
}

async function main() {
  if (apply) {
    if (!reportPathArgument || !isAbsolute(reportPathArgument)) {
      throw new Error("Applying rollback requires an absolute --report-path=<path> for durable results.");
    }
    const reportPath = resolve(reportPathArgument);
    await mkdir(dirname(reportPath), { recursive: true });
    reportFile = await open(reportPath, "a");
    await writeReport({ event: "run-started", mode: "apply" });
  }
  let workspaces = 0;
  let referencesProcessed = 0;
  await forEachReadyTenant(async (workspaceId) => {
    if (workspaceFilter && workspaceFilter !== workspaceId) return;
    workspaces += 1;
    let cursor: string | undefined;
    while (true) {
      const references = await prisma.mediaObjectReference.findMany({
        where: { workspaceId, ...(cursor ? { id: { gt: cursor } } : {}) },
        orderBy: { id: "asc" },
        take: 1,
        select: { id: true, workspaceId: true, referenceType: true, referenceId: true },
      });
      const reference = references[0];
      if (!reference) break;
      const outcome = await restoreReference(reference);
      await writeReport({
        workspaceId,
        recordType: reference.referenceType,
        recordId: reference.referenceId,
        outcome,
        sourceDataRetained: true,
        objectsDeleted: false,
      });
      referencesProcessed += 1;
      cursor = reference.id;
    }
  });
  if (workspaceFilter && workspaces === 0) {
    throw new Error(`No ready tenant workspace matched "${workspaceFilter}".`);
  }
  await writeReport({ event: "run-completed", mode: apply ? "apply" : "dry-run", workspaces, referencesProcessed });
  console.log(`${apply ? "Rollback compatibility restore complete" : "Rollback compatibility dry run complete"}: ${referencesProcessed} reference rows in ${workspaces} workspaces. MediaObject rows and physical objects were not deleted.`);
}

main()
  .catch((error: unknown) => {
    runFailed = true;
    console.error("Media-object rollback compatibility restore stopped. Physical media was not deleted.", error);
    return writeReport({ event: "run-failed", errorType: error instanceof Error ? error.name : "UnknownError" })
      .catch((reportError: unknown) => {
        console.error("The durable rollback report could not record the failure.", reportError);
      });
  })
  .finally(async () => {
    if (runFailed) process.exitCode = 1;
    await reportFile?.close();
    await closeTenantClients();
    await centralPrisma.$disconnect();
  });
