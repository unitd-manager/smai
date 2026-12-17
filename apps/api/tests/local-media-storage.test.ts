import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const storageDir = await mkdtemp(join(tmpdir(), "smai-media-test-"));
process.env.MEDIA_STORAGE_DIR = storageDir;
const storage = await import("../src/services/local-media-storage.js");

test("local media files round-trip and support byte ranges without database storage", async () => {
  const key = "workspaces/workspace-1/media/file-1";
  const storageKey = storage.toLocalStorageKey(key);
  await storage.putLocalStoredObject(key, Buffer.from("abcdef"));

  assert.deepEqual(await storage.readLocalStoredObject(key), Buffer.from("abcdef"));
  const ranged = await storage.openLocalStoredObject(key, "bytes=1-3");
  const chunks: Buffer[] = [];
  for await (const chunk of ranged.stream) chunks.push(Buffer.from(chunk));
  assert.equal(ranged.statusCode, 206);
  assert.equal(ranged.contentRange, "bytes 1-3/6");
  assert.deepEqual(Buffer.concat(chunks), Buffer.from("bcd"));
  assert.equal(storage.fromLocalStorageKey(storageKey), key);
});

test("local media keys reject path traversal and invalid byte ranges", async () => {
  assert.throws(() => storage.toLocalStorageKey("../outside"));
  const key = "workspaces/workspace-1/media/file-2";
  await storage.putLocalStoredObject(key, Buffer.from("abc"));
  await assert.rejects(() => storage.openLocalStoredObject(key, "bytes=8-9"), RangeError);
});

test("content-addressed local file writes are idempotent and verify existing bytes", async () => {
  const source = join(storageDir, "source.bin");
  const bytes = Buffer.from("video bytes");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  await writeFile(source, bytes);

  await storage.putLocalStoredFileIfAbsent("media-objects/hash/file", source, sha256);
  await storage.putLocalStoredFileIfAbsent("media-objects/hash/file", source, sha256);
  assert.deepEqual(await storage.readLocalStoredObject("media-objects/hash/file"), bytes);
  await assert.rejects(
    () => storage.putLocalStoredFileIfAbsent("media-objects/hash/file", source, "0".repeat(64)),
    /does not match the source file/,
  );
});

test.after(async () => {
  await rm(storageDir, { recursive: true, force: true });
});
