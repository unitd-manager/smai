import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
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

test.after(async () => {
  await rm(storageDir, { recursive: true, force: true });
});
