import { createReadStream, createWriteStream, type ReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { env } from "../env.js";

const localPrefix = "local://";
const apiRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function mediaRoot() {
  const configured = env.MEDIA_STORAGE_DIR ?? "uploads";
  return isAbsolute(configured) ? resolve(configured) : resolve(apiRoot, configured);
}

function getLocalPath(key: string) {
  const normalized = key.replace(/\\/g, "/");
  if (!normalized || normalized.startsWith("/") || normalized.split("/").some((part) => !part || part === "." || part === "..")) {
    throw new Error("Invalid local media storage key.");
  }
  const root = mediaRoot();
  const path = resolve(root, ...normalized.split("/"));
  const relativePath = relative(root, path);
  if (!relativePath || relativePath === ".." || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) {
    throw new Error("Invalid local media storage key.");
  }
  return path;
}

export function toLocalStorageKey(key: string) {
  getLocalPath(key);
  return `${localPrefix}${key}`;
}

export function fromLocalStorageKey(storageKey: string) {
  if (!storageKey.startsWith(localPrefix)) return null;
  const key = storageKey.slice(localPrefix.length);
  getLocalPath(key);
  return key;
}

export async function putLocalStoredObject(key: string, body: Uint8Array) {
  const path = getLocalPath(key);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, body, { flag: "wx" });
}

export async function putLocalStoredObjectIfAbsent(key: string, body: Uint8Array) {
  const path = getLocalPath(key);
  await mkdir(dirname(path), { recursive: true });
  try {
    await writeFile(path, body, { flag: "wx" });
    return;
  } catch (error) {
    if (!error || typeof error !== "object" || !("code" in error) || error.code !== "EEXIST") throw error;
    const existing = await readFile(path);
    if (!Buffer.from(existing).equals(Buffer.from(body))) {
      throw new Error("Existing local media at the content-addressed key does not match the uploaded bytes.");
    }
  }
}

async function hashFile(filePath: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

export async function putLocalStoredFileIfAbsent(key: string, filePath: string, expectedSha256: string) {
  const destination = getLocalPath(key);
  await mkdir(dirname(destination), { recursive: true });
  try {
    await pipeline(createReadStream(filePath), createWriteStream(destination, { flags: "wx" }));
    if (await hashFile(destination) !== expectedSha256) {
      await unlink(destination);
      throw new Error("The local media copy failed SHA-256 verification.");
    }
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "EEXIST") {
      if (await hashFile(destination) !== expectedSha256) {
        throw new Error("Existing local media at the content-addressed key does not match the source file.");
      }
      return;
    }
    try {
      await unlink(destination);
    } catch (cleanupError) {
      if (!(cleanupError && typeof cleanupError === "object" && "code" in cleanupError && cleanupError.code === "ENOENT")) {
        throw new AggregateError([error, cleanupError], "The failed local media copy could not be cleaned up.");
      }
    }
    throw error;
  }
}

export async function readLocalStoredObject(key: string) {
  return readFile(getLocalPath(key));
}

export async function deleteLocalStoredObject(key: string) {
  await unlink(getLocalPath(key));
}

export async function openLocalStoredObject(
  key: string,
  rangeHeader?: string,
): Promise<{ stream: ReadStream; size: number; contentLength: number; contentRange?: string; statusCode: 200 | 206 }> {
  const path = getLocalPath(key);
  const { size } = await stat(path);
  if (!rangeHeader) {
    return { stream: createReadStream(path), size, contentLength: size, statusCode: 200 };
  }
  const range = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
  if (!range || size === 0 || (!range[1] && !range[2])) {
    throw new RangeError("The requested file range is invalid.");
  }
  let start: number;
  let end: number;
  if (!range[1]) {
    const suffixLength = Number(range[2]);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) throw new RangeError("The requested file range is invalid.");
    start = Math.max(0, size - suffixLength);
    end = size - 1;
  } else {
    start = Number(range[1]);
    end = range[2] ? Number(range[2]) : size - 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || start >= size) {
      throw new RangeError("The requested file range is invalid.");
    }
    end = Math.min(end, size - 1);
  }
  return {
    stream: createReadStream(path, { start, end }),
    size,
    contentLength: end - start + 1,
    contentRange: `bytes ${start}-${end}/${size}`,
    statusCode: 206,
  };
}
