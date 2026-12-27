import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client, type GetObjectCommandOutput } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { env } from "../env.js";
import { fromLocalStorageKey, readLocalStoredObject } from "./local-media-storage.js";

const s3ObjectPrefix = "s3://";
let client: S3Client | null = null;
const e2eStorage = process.env.SMAI_E2E_API_SERVER === "1"
  ? (await import("../test-support/e2e-mocks.js")).e2eStorage
  : null;

function storageConfiguration() {
  if (!env.S3_BUCKET) {
    throw new Error("Large uploads need S3-compatible storage. Configure S3_BUCKET, S3_REGION, S3_ENDPOINT (if required), and credentials on the API.");
  }
  if (Boolean(env.S3_ACCESS_KEY_ID) !== Boolean(env.S3_SECRET_ACCESS_KEY)) {
    throw new Error("Set both S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY, or leave both empty to use the hosting platform's IAM role.");
  }
  return {
    bucket: env.S3_BUCKET,
    region: env.S3_REGION ?? "us-east-1",
    endpoint: env.S3_ENDPOINT,
    forcePathStyle: env.S3_FORCE_PATH_STYLE === "true",
    credentials: env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY
      ? { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY }
      : undefined,
  };
}

function getClient() {
  const config = storageConfiguration();
  client ??= new S3Client({
    region: config.region,
    ...(config.endpoint ? { endpoint: config.endpoint } : {}),
    forcePathStyle: config.forcePathStyle,
    ...(config.credentials ? { credentials: config.credentials } : {}),
  });
  return { client, bucket: config.bucket };
}

export function isObjectStorageConfigured() {
  if (e2eStorage) return true;
  return env.MEDIA_STORAGE_PROVIDER !== "local" && Boolean(env.S3_BUCKET && env.S3_REGION);
}

export function toObjectStorageKey(key: string) {
  if (!key || key.includes("\0")) throw new Error("Invalid object-storage key.");
  return `${s3ObjectPrefix}${key}`;
}

export function fromObjectStorageKey(storageKey: string) {
  return storageKey.startsWith(s3ObjectPrefix) ? storageKey.slice(s3ObjectPrefix.length) : null;
}

export async function createUploadUrl(input: {
  key: string;
  mimeType: string;
  workspaceId: string;
  ownerId: string;
}) {
  const { client: s3, bucket } = getClient();
  const command = new PutObjectCommand({
    Bucket: bucket,
    Key: input.key,
    ContentType: input.mimeType,
    Metadata: { workspaceid: input.workspaceId, ownerid: input.ownerId },
  });
  const url = await getSignedUrl(s3, command, { expiresIn: 15 * 60 });
  return {
    url,
    headers: {
      "Content-Type": input.mimeType,
      "x-amz-meta-workspaceid": input.workspaceId,
      "x-amz-meta-ownerid": input.ownerId,
    },
  };
}

export async function inspectStoredObject(key: string) {
  const { client: s3, bucket } = getClient();
  const object = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
  return {
    sizeBytes: object.ContentLength ?? 0,
    mimeType: object.ContentType ?? "",
    workspaceId: object.Metadata?.workspaceid ?? "",
    ownerId: object.Metadata?.ownerid ?? "",
  };
}

export async function readObjectPrefix(key: string) {
  const { client: s3, bucket } = getClient();
  const result = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key, Range: "bytes=0-15" }));
  if (!result.Body) throw new Error("The uploaded object has no readable content.");
  return Buffer.from(await result.Body.transformToByteArray());
}

export async function hashStoredObject(key: string) {
  if (e2eStorage) return e2eStorage.hashStoredObject(key);
  const object = await getStoredObject(key);
  if (!object.Body) throw new Error("The uploaded object has no readable content.");
  const hash = createHash("sha256");
  let sizeBytes = 0;
  const prefix: Buffer[] = [];
  let prefixSize = 0;
  const stream = Readable.from(object.Body.transformToWebStream() as AsyncIterable<Uint8Array>);
  for await (const chunk of stream) {
    const bytes = Buffer.from(chunk as Uint8Array);
    hash.update(bytes);
    sizeBytes += bytes.length;
    if (prefixSize < 16) {
      const start = bytes.subarray(0, 16 - prefixSize);
      prefix.push(start);
      prefixSize += start.length;
    }
  }
  return { sha256: hash.digest("hex"), sizeBytes, prefix: Buffer.concat(prefix) };
}

export async function readStoredBytes(storageKey: string, fileData: Uint8Array | null) {
  if (e2eStorage) return e2eStorage.readStoredBytes(storageKey, fileData);
  const key = fromObjectStorageKey(storageKey);
  if (key) {
    const object = await getStoredObject(key);
    if (!object.Body) return null;
    return Buffer.from(await object.Body.transformToByteArray());
  }
  const localKey = fromLocalStorageKey(storageKey);
  if (localKey) return readLocalStoredObject(localKey);
  return fileData ? Buffer.from(fileData) : null;
}

export async function putStoredObject(
  key: string,
  body: Uint8Array,
  mimeType: string,
  metadata?: Record<string, string>,
) {
  if (e2eStorage) {
    e2eStorage.putStoredObject(key, body);
    return;
  }
  const { client: s3, bucket } = getClient();
  await s3.send(new PutObjectCommand({
    Bucket: bucket,
    Key: key,
    Body: body,
    ContentType: mimeType,
    ...(metadata ? { Metadata: metadata } : {}),
  }));
}

export async function putStoredFile(
  key: string,
  filePath: string,
  mimeType: string,
  metadata?: Record<string, string>,
) {
  const { client: s3, bucket } = getClient();
  const file = await stat(filePath);
  await s3.send(new PutObjectCommand({
    Bucket: bucket,
    Key: key,
    Body: createReadStream(filePath),
    ContentLength: file.size,
    ContentType: mimeType,
    ...(metadata ? { Metadata: metadata } : {}),
  }));
}

export async function getStoredObject(key: string, range?: string) {
  if (e2eStorage) {
    const fullBytes = e2eStorage.readStoredBytes(toObjectStorageKey(key), null);
    if (!fullBytes) return { Body: undefined, $metadata: { httpStatusCode: 404 } } as GetObjectCommandOutput;
    const rangeMatch = range ? /^bytes=(\d*)-(\d*)$/.exec(range) : null;
    const start = rangeMatch?.[1] ? Number(rangeMatch[1]) : 0;
    const end = rangeMatch?.[2] ? Number(rangeMatch[2]) : fullBytes.length - 1;
    const bytes = rangeMatch ? fullBytes.subarray(start, end + 1) : fullBytes;
    const body = Readable.from(bytes) as Readable & {
      transformToWebStream: () => ReadableStream<Uint8Array>;
      transformToByteArray: () => Promise<Uint8Array>;
    };
    body.transformToWebStream = () => Readable.toWeb(Readable.from(bytes)) as ReadableStream<Uint8Array>;
    body.transformToByteArray = async () => Uint8Array.from(bytes);
    return {
      Body: body as GetObjectCommandOutput["Body"],
      ContentLength: bytes.length,
      ...(rangeMatch ? { ContentRange: `bytes ${start}-${start + bytes.length - 1}/${fullBytes.length}` } : {}),
      $metadata: { httpStatusCode: rangeMatch ? 206 : 200 },
    } as GetObjectCommandOutput;
  }
  const { client: s3, bucket } = getClient();
  return s3.send(new GetObjectCommand({ Bucket: bucket, Key: key, ...(range ? { Range: range } : {}) }));
}

export async function deleteStoredObject(key: string) {
  if (e2eStorage) {
    e2eStorage.deleteStoredObject(key);
    return;
  }
  const { client: s3, bucket } = getClient();
  await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
}
