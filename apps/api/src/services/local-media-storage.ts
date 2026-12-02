import { createReadStream, type ReadStream } from "node:fs";
import { mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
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
