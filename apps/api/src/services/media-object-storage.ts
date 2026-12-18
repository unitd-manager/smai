import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import type { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { fromObjectStorageKey, hashStoredObject, isObjectStorageConfigured, putStoredFile, putStoredObject, readStoredBytes, toObjectStorageKey } from "./object-storage.js";
import { fromLocalStorageKey, putLocalStoredFileIfAbsent, putLocalStoredObjectIfAbsent, toLocalStorageKey } from "./local-media-storage.js";
import { createMediaObjectReferenceKey, createMediaObjectReferenceOwnerKey, createMediaObjectScopeKey } from "./media-object-scope.js";

type UploadScope = {
  workspaceId: string;
  siteId: string | null;
  brandId: string | null;
};

type MediaObjectClient = Pick<Prisma.TransactionClient, "mediaAsset" | "mediaObject">;
const defaultMediaObjectClient = prisma as unknown as MediaObjectClient;

function isUniqueConstraintError(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === "P2002");
}

function contentAddressedKey(scopeKey: string, sha256: string) {
  return `media-objects/${scopeKey}/${sha256}`;
}

const embeddedMediaType = /^data:(image\/(?:jpeg|png|webp|svg\+xml)|video\/mp4|audio\/(?:mpeg|wav));(base64|charset=utf-8),([\s\S]*)$/i;
const maxEmbeddedMediaBytes = 50 * 1024 * 1024;

function decodeEmbeddedMedia(value: string) {
  const match = embeddedMediaType.exec(value);
  if (!match) return null;
  const [, mimeType, encoding, content] = match;
  if (!mimeType || !encoding || content === undefined) throw new Error("Embedded media data URI is malformed.");
  if ((encoding.toLowerCase() === "base64" && content.length > Math.ceil(maxEmbeddedMediaBytes * 4 / 3) + 4) ||
    (encoding.toLowerCase() !== "base64" && content.length > maxEmbeddedMediaBytes * 3)) {
    return null;
  }
  if (encoding.toLowerCase() === "base64" && !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(content)) {
    throw new Error("Embedded media data URI contains invalid base64.");
  }
  const bytes = encoding.toLowerCase() === "base64"
    ? Buffer.from(content, "base64")
    : Buffer.from(decodeURIComponent(content), "utf8");
  if (!bytes.length) throw new Error("Embedded media must be non-empty.");
  if (bytes.length > maxEmbeddedMediaBytes) return null;
  return { mimeType: mimeType.toLowerCase(), bytes };
}

function assetIdFromMediaReference(value: string) {
  const mediaUri = /^media:\/\/([A-Za-z0-9_-]+)$/.exec(value)?.[1];
  if (mediaUri) return mediaUri;
  const uploadUrl = /(?:^|\/)api\/media\/uploads\/([^/?#]+)\/(?:file|thumbnail)(?:[?#].*)?$/.exec(value)?.[1];
  if (!uploadUrl) return null;
  try {
    return decodeURIComponent(uploadUrl);
  } catch {
    throw new Error("Media upload reference contains an invalid asset ID.");
  }
}

export async function externalizeEmbeddedMedia(
  value: unknown,
  scope: UploadScope,
  client: MediaObjectClient = defaultMediaObjectClient,
): Promise<unknown> {
  if (typeof value === "string") {
    const referencedObjectId = /(?:^|\/)api\/media\/objects\/([^/?#]+)\/file(?:[?#].*)?$/.exec(value)?.[1];
    if (referencedObjectId) return `media-object://${decodeURIComponent(referencedObjectId)}`;
    const assetId = assetIdFromMediaReference(value);
    if (assetId) {
      const asset = await client.mediaAsset.findFirst({
        where: { id: assetId, workspaceId: scope.workspaceId },
        select: { mediaObjectId: true },
      });
      if (asset?.mediaObjectId) return `media-object://${asset.mediaObjectId}`;
    }
    const embedded = decodeEmbeddedMedia(value);
    if (!embedded) return value;
    const object = await registerMediaObject({
      ...scope,
      bytes: embedded.bytes,
      mimeType: embedded.mimeType,
      sizeBytes: embedded.bytes.length,
      sha256: createHash("sha256").update(embedded.bytes).digest("hex"),
    }, client);
    return `media-object://${object.id}`;
  }
  if (Array.isArray(value)) {
    const result: unknown[] = [];
    for (const item of value) result.push(await externalizeEmbeddedMedia(item, scope, client));
    return result;
  }
  if (value && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      result[key] = await externalizeEmbeddedMedia(item, scope, client);
    }
    return result;
  }
  return value;
}

type CollectedReference = { objectId?: string; assetId?: string; storageKey?: string; path: string };
const mediaAssetIdFields = new Set([
  "mediaAssetId",
  "mediaAssetIds",
  "visualAssetId",
  "sourceAssetId",
  "sourceVideoAssetId",
  "voiceSampleAssetId",
  "importedMediaAssetId",
]);

function collectReferences(value: unknown, path = "$", found: CollectedReference[] = []): CollectedReference[] {
  if (typeof value === "string") {
    const id = /^media-object:\/\/([A-Za-z0-9_-]+)$/.exec(value)?.[1];
    if (id) found.push({ objectId: id, path });
    else {
      const assetId = assetIdFromMediaReference(value);
      if (assetId) found.push({ assetId, path });
    }
  } else if (Array.isArray(value)) {
    value.forEach((item, index) => {
      if (typeof item === "string" && mediaAssetIdFields.has(path.slice(path.lastIndexOf(".") + 1))) {
        found.push({ assetId: item, path: `${path}[${index}]` });
      } else {
        collectReferences(item, `${path}[${index}]`, found);
      }
    });
  } else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      const childPath = `${path}.${key}`;
      if (key === "storageKey" && typeof item === "string") found.push({ storageKey: item, path: childPath });
      else if (mediaAssetIdFields.has(key) && typeof item === "string") found.push({ assetId: item, path: childPath });
      else collectReferences(item, childPath, found);
    }
  }
  return found;
}

function storedReferencePath(path: string) {
  if (path.length <= 191) return path;
  return `${path.slice(0, 120)}#${createHash("sha256").update(path).digest("hex").slice(0, 64)}`;
}

async function getReferenceOwnerScope(
  tx: Prisma.TransactionClient,
  input: { workspaceId: string; referenceType: string; referenceId: string },
): Promise<UploadScope> {
  const { workspaceId, referenceType, referenceId } = input;
  if (referenceType === "Design") {
    const row = await tx.design.findFirst({
      where: { id: referenceId, workspaceId },
      select: { siteId: true, brandId: true },
    });
    if (row) return { workspaceId, siteId: row.siteId, brandId: row.brandId };
  } else if (referenceType === "GeneratedContent") {
    const row = await tx.generatedContent.findFirst({
      where: { id: referenceId, workspaceId },
      select: { siteId: true, brandId: true },
    });
    if (row) return { workspaceId, siteId: row.siteId, brandId: row.brandId };
  } else if (referenceType === "PostTarget") {
    const row = await tx.postTarget.findFirst({
      where: { id: referenceId, workspaceId },
      select: { siteId: true, post: { select: { brandId: true } } },
    });
    if (row) return { workspaceId, siteId: row.siteId, brandId: row.post.brandId };
  } else if (referenceType === "ContentVersion") {
    const row = await tx.contentVersion.findFirst({
      where: { id: referenceId, workspaceId },
      select: {
        siteId: true,
        design: { select: { siteId: true, brandId: true } },
        generatedContent: { select: { siteId: true, brandId: true } },
      },
    });
    if (row) {
      const owner = row.design ?? row.generatedContent;
      return {
        workspaceId,
        siteId: row.siteId ?? owner?.siteId ?? null,
        brandId: owner?.brandId ?? null,
      };
    }
  } else if (referenceType === "VideoRenderJob") {
    const row = await tx.videoRenderJob.findFirst({
      where: { id: referenceId, workspaceId },
      select: { siteId: true, brandId: true },
    });
    if (row) return { workspaceId, siteId: row.siteId, brandId: row.brandId };
  } else if (referenceType === "BrandKit") {
    const row = await tx.brandKit.findFirst({
      where: { id: referenceId, workspaceId },
      select: { brandId: true },
    });
    if (row) return { workspaceId, siteId: null, brandId: row.brandId };
  } else if (referenceType === "Approval") {
    const row = await tx.approval.findFirst({
      where: { id: referenceId, workspaceId },
      select: { post: { select: { siteId: true, brandId: true } } },
    });
    if (row) return { workspaceId, siteId: row.post.siteId, brandId: row.post.brandId };
  }
  throw new Error(`The ${referenceType} media-reference owner is unavailable in this workspace.`);
}

export async function syncMediaObjectReferences(
  tx: Prisma.TransactionClient,
  input: {
    workspaceId: string;
    referenceType: string;
    referenceId: string;
    value: unknown;
  },
) {
  const ownerScope = await getReferenceOwnerScope(tx, input);
  const references = collectReferences(input.value);
  const assetIds = [...new Set(references.flatMap(({ assetId }) => assetId ? [assetId] : []))];
  const assetRows = assetIds.length
    ? await tx.mediaAsset.findMany({
        where: { workspaceId: input.workspaceId, id: { in: assetIds } },
        select: { id: true, mediaObjectId: true },
      })
    : [];
  const storageKeys = [...new Set(references.flatMap(({ storageKey }) => storageKey ? [storageKey] : []))];
  const storageKeyObjects = storageKeys.length
    ? await tx.mediaObject.findMany({
        where: { workspaceId: input.workspaceId, storageKey: { in: storageKeys }, status: "READY", deletedAt: null },
        select: { id: true, storageKey: true },
      })
    : [];
  const resolvedReferences = references.map((reference) => ({
    ...reference,
    objectId: reference.objectId ??
      (reference.assetId ? assetRows.find((asset) => asset.id === reference.assetId)?.mediaObjectId ?? undefined : undefined) ??
      (reference.storageKey ? storageKeyObjects.find((object) => object.storageKey === reference.storageKey)?.id : undefined),
  }));
  const objectIds = [...new Set(resolvedReferences.flatMap(({ objectId }) => objectId ? [objectId] : []))];
  const objects = objectIds.length
    ? await tx.mediaObject.findMany({
        where: { workspaceId: input.workspaceId, id: { in: objectIds }, status: "READY", deletedAt: null },
        select: { id: true, workspaceId: true, siteId: true, brandId: true, scopeKey: true },
      })
    : [];
  if (objects.length !== objectIds.length) {
    throw new Error("A referenced media object is unavailable in this workspace and brand scope.");
  }
  if (objects.some((object) =>
    object.brandId !== ownerScope.brandId ||
    (object.siteId !== null && object.siteId !== ownerScope.siteId))) {
    throw new Error("A referenced media object does not match its owner's site and brand scope.");
  }
  await tx.mediaObjectReference.deleteMany({
    where: {
      ownerKey: createMediaObjectReferenceOwnerKey({
        workspaceId: input.workspaceId,
        referenceType: input.referenceType,
        referenceId: input.referenceId,
      }),
    },
  });
  if (!references.length) return;
  const objectsById = new Map(objects.map((object) => [object.id, object]));
  const uniqueReferences = new Map<string, CollectedReference>();
  for (const reference of resolvedReferences) {
    if (!reference.objectId) continue;
    const path = storedReferencePath(reference.path);
    uniqueReferences.set(`${reference.objectId}:${path}`, { ...reference, path });
  }
  const rows = [...uniqueReferences.values()].map((reference) => {
    const objectId = reference.objectId;
    if (!objectId) return null;
    const object = objectsById.get(objectId);
    if (!object) throw new Error("A referenced media object is unavailable in this workspace and brand scope.");
    return {
      workspaceId: input.workspaceId,
      siteId: object.siteId,
      brandId: object.brandId,
      scopeKey: object.scopeKey,
      mediaObjectId: object.id,
      referenceType: input.referenceType,
      referenceId: input.referenceId,
      referencePath: reference.path,
      referenceKey: createMediaObjectReferenceKey({
        workspaceId: input.workspaceId,
        referenceType: input.referenceType,
        referenceId: input.referenceId,
        referencePath: reference.path,
      }),
      ownerKey: createMediaObjectReferenceOwnerKey({
        workspaceId: input.workspaceId,
        referenceType: input.referenceType,
        referenceId: input.referenceId,
      }),
    };
  });
  await tx.mediaObjectReference.createMany({ data: rows.filter((row): row is NonNullable<typeof row> => row !== null) });
}

export async function resolveMediaObjectUris(
  value: unknown,
  workspaceId: string,
  mode: "url" | "data" = "url",
  scope?: Pick<UploadScope, "siteId" | "brandId">,
): Promise<unknown> {
  const references = collectReferences(value);
  const objectIds = [...new Set(references.flatMap(({ objectId }) => objectId ? [objectId] : []))];
  if (!objectIds.length) return value;
  const objects = await prisma.mediaObject.findMany({
    where: {
      workspaceId,
      id: { in: objectIds },
      status: "READY",
      deletedAt: null,
      ...(scope ? {
        brandId: scope.brandId,
        ...(scope.siteId ? { OR: [{ siteId: scope.siteId }, { siteId: null }] } : { siteId: null }),
      } : {}),
    },
    select: { id: true, mimeType: true, storageKey: true, sizeBytes: true },
  });
  if (objects.length !== objectIds.length) throw new Error("A referenced media object could not be resolved in the requested tenant scope.");
  if (mode === "url") {
    const brandQuery = scope?.brandId ? `?brandId=${encodeURIComponent(scope.brandId)}` : "";
    const values = new Map(objectIds.map((id) => [id, `/api/media/objects/${encodeURIComponent(id)}/file${brandQuery}`]));
    const replaceUrls = (current: unknown): unknown => {
      if (typeof current === "string") {
        const id = /^media-object:\/\/([A-Za-z0-9_-]+)$/.exec(current)?.[1];
        return id ? values.get(id) ?? current : current;
      }
      if (Array.isArray(current)) return current.map(replaceUrls);
      if (current && typeof current === "object") {
        return Object.fromEntries(Object.entries(current).map(([key, item]) => [key, replaceUrls(item)]));
      }
      return current;
    };
    return replaceUrls(value);
  }
  const values = new Map<string, string>();
  for (const object of objects) {
    if (object.sizeBytes > BigInt(50 * 1024 * 1024)) {
      throw new Error(`Media object "${object.id}" is too large to inline for server-side rendering.`);
    }
    const bytes = await readStoredBytes(object.storageKey, null);
    if (!bytes) throw new Error(`Media object "${object.id}" is unavailable in storage.`);
    values.set(object.id, `data:${object.mimeType};base64,${bytes.toString("base64")}`);
  }
  const replace = (current: unknown): unknown => {
    if (typeof current === "string") {
      const id = /^media-object:\/\/([A-Za-z0-9_-]+)$/.exec(current)?.[1];
      return id ? values.get(id) ?? current : current;
    }
    if (Array.isArray(current)) return current.map(replace);
    if (current && typeof current === "object") {
      return Object.fromEntries(Object.entries(current).map(([key, item]) => [key, replace(item)]));
    }
    return current;
  };
  return replace(value);
}

async function findReadyObject(client: MediaObjectClient, scope: UploadScope, scopeKey: string, sha256: string) {
  const object = await client.mediaObject.findFirst({
    where: { workspaceId: scope.workspaceId, scopeKey, sha256, status: "READY", deletedAt: null },
    select: { id: true, storageKey: true, sizeBytes: true, mimeType: true, sha256: true },
  });
  if (!object) return null;
  return object;
}

export async function registerMediaObject(input: UploadScope & {
  bytes?: Uint8Array;
  storageKey?: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
}, client: MediaObjectClient = defaultMediaObjectClient) {
  if (!/^[a-f0-9]{64}$/.test(input.sha256)) throw new Error("Invalid SHA-256 digest.");
  if (!Number.isSafeInteger(input.sizeBytes) || input.sizeBytes < 1) throw new Error("Invalid media size.");
  const scopeKey = createMediaObjectScopeKey(input);
  const existing = await findReadyObject(client, input, scopeKey, input.sha256);
  if (existing) {
    if (existing.sizeBytes !== BigInt(input.sizeBytes) || existing.mimeType !== input.mimeType) {
      throw new Error("The existing media object does not match the verified upload metadata.");
    }
    return { ...existing, scopeKey, reused: true };
  }

  let storageKey = input.storageKey;
  if (input.bytes) {
    if (createHash("sha256").update(input.bytes).digest("hex") !== input.sha256) {
      throw new Error("Media changed before it could be stored.");
    }
    const key = contentAddressedKey(scopeKey, input.sha256);
    if (isObjectStorageConfigured()) {
      storageKey = toObjectStorageKey(key);
      await putStoredObject(key, input.bytes, input.mimeType, { sha256: input.sha256, workspaceid: input.workspaceId });
      const stored = await hashStoredObject(key);
      if (stored.sha256 !== input.sha256 || stored.sizeBytes !== input.sizeBytes) {
        throw new Error("The stored media object did not match its verified source bytes.");
      }
    } else {
      storageKey = toLocalStorageKey(key);
      await putLocalStoredObjectIfAbsent(key, input.bytes);
    }
  }
  if (!storageKey || (!fromObjectStorageKey(storageKey) && !fromLocalStorageKey(storageKey))) {
    throw new Error("A supported media storage key is required.");
  }

  try {
    const object = await client.mediaObject.create({
      data: {
        workspaceId: input.workspaceId,
        siteId: input.siteId,
        brandId: input.brandId,
        scopeKey,
        sha256: input.sha256,
        mimeType: input.mimeType,
        sizeBytes: BigInt(input.sizeBytes),
        storageKey,
        status: "READY",
        verifiedAt: new Date(),
      },
      select: { id: true, storageKey: true, sizeBytes: true, mimeType: true, sha256: true },
    });
    return { ...object, scopeKey, reused: false };
  } catch (error) {
    if (!isUniqueConstraintError(error)) throw error;
    const raced = await findReadyObject(client, input, scopeKey, input.sha256);
    if (!raced || raced.sizeBytes !== BigInt(input.sizeBytes) || raced.mimeType !== input.mimeType) throw error;
    return { ...raced, scopeKey, reused: true };
  }
}

export async function registerMediaObjectFromFile(
  input: UploadScope & { filePath: string; mimeType: string },
  client: MediaObjectClient = defaultMediaObjectClient,
) {
  const sizeBytes = (await stat(input.filePath)).size;
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 1) throw new Error("Invalid media file size.");
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(input.filePath)) hash.update(chunk as Buffer);
  const sha256 = hash.digest("hex");
  const scopeKey = createMediaObjectScopeKey(input);
  const existing = await findReadyObject(client, input, scopeKey, sha256);
  if (existing) {
    if (existing.sizeBytes !== BigInt(sizeBytes) || existing.mimeType !== input.mimeType) {
      throw new Error("The existing media object does not match the verified file metadata.");
    }
    return { ...existing, scopeKey, reused: true };
  }

  const key = contentAddressedKey(scopeKey, sha256);
  let storageKey: string;
  if (isObjectStorageConfigured()) {
    storageKey = toObjectStorageKey(key);
    await putStoredFile(key, input.filePath, input.mimeType, { sha256, workspaceid: input.workspaceId });
    const stored = await hashStoredObject(key);
    if (stored.sha256 !== sha256 || stored.sizeBytes !== sizeBytes) {
      throw new Error("The stored media file did not match its verified source bytes.");
    }
  } else {
    storageKey = toLocalStorageKey(key);
    await putLocalStoredFileIfAbsent(key, input.filePath, sha256);
  }
  return registerMediaObject({ ...input, storageKey, sizeBytes, sha256 }, client);
}
