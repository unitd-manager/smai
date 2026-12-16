import assert from "node:assert/strict";
import sharp from "sharp";
import test from "node:test";
import { compactImagePreviewUrl } from "../src/services/image-preview.js";

test("compact image previews are returned as bounded WebP thumbnails", async () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="480"><rect width="960" height="480" fill="#24364b"/></svg>`;
  const source = `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
  const preview = await compactImagePreviewUrl(`${source}${" ".repeat(100_000)}`, 200_000, "test");

  assert.ok(preview?.startsWith("data:image/webp;base64,"));
  const image = await sharp(Buffer.from(preview!.split(",")[1]!, "base64")).metadata();
  assert.ok(image.width! <= 480);
  assert.ok(image.height! <= 480);
});

test("compact image previews reject sources above the configured bound", async () => {
  assert.equal(await compactImagePreviewUrl("data:image/png;base64,AAAA", 8, "test"), null);
});
