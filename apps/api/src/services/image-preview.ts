import sharp from "sharp";

export async function compactImagePreviewUrl(
  previewUrl: string | null,
  maxSourceLength = 1_000_000,
  contextId = "unknown",
): Promise<string | null> {
  if (!previewUrl || previewUrl.length > maxSourceLength) return null;
  if (previewUrl.startsWith("data:image/svg+xml")) return previewUrl;
  if (previewUrl.length <= 100_000) return previewUrl;
  const commaIndex = previewUrl.indexOf(",");
  if (!previewUrl.startsWith("data:image/") || commaIndex < 0) return null;
  try {
    const header = previewUrl.slice(0, commaIndex);
    const payload = previewUrl.slice(commaIndex + 1);
    const image = header.endsWith(";base64")
      ? Buffer.from(payload, "base64")
      : Buffer.from(decodeURIComponent(payload), "utf8");
    const thumbnail = await sharp(image, { limitInputPixels: 25_000_000 })
      .resize({ width: 1600, height: 1600, fit: "inside" })
      .webp({ quality: 92 })
      .toBuffer();
    return `data:image/webp;base64,${thumbnail.toString("base64")}`;
  } catch (error) {
    console.warn("Could not create a compact image preview", {
      contextId,
      detail: error instanceof Error ? error.message : "Unknown image error",
    });
    return null;
  }
}
