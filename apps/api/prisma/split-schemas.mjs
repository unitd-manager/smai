import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const canonicalPath = resolve(root, "schema.prisma");
const source = await readFile(canonicalPath, "utf8");
const blockPattern = /^(generator|datasource|enum|model)\s+([A-Za-z0-9_]+)\s*\{\r?\n([\s\S]*?)^\}/gm;
const blocks = [...source.matchAll(blockPattern)].map((match) => ({
  kind: match[1],
  name: match[2],
  body: match[3],
}));
const modelNames = new Set(blocks.filter((block) => block.kind === "model").map((block) => block.name));
const centralModels = new Set([
  "User",
  "Reseller",
  "Workspace",
  "Membership",
  "Subscription",
  "Plan",
  "RefreshToken",
  "PasswordResetToken",
  "TeamInvite",
  "MetaDataDeletionRequest",
  "ContactMessage",
  "DemoRequest",
  "PartnerApplication",
  "NewsletterSubscriber",
  "TenantDatabase",
  "TenantShard",
  "TenantShardAllocator",
]);
const tenantModels = new Set([...modelNames].filter((name) => !centralModels.has(name) || name === "Workspace"));

function renderModel(block, retainedModels, tenantWorkspaceStub = false) {
  const lines = block.body.split(/\r?\n/);
  const kept = lines.filter((line) => {
    const field = line.match(/^\s*(\w+)\s+([A-Z]\w*)(?:\[\]|\?)?(?:\s|$)/);
    if (tenantWorkspaceStub) {
      return field ? field[1] === "id" || (field[2] !== "Workspace" && retainedModels.has(field[2])) : false;
    }
    return !field || !modelNames.has(field[2]) || retainedModels.has(field[2]);
  });
  return `model ${block.name} {\n${kept.join("\n")}\n}`;
}

function renderSchema(kind, outputPath, models) {
  const generator = blocks.find((block) => block.kind === "generator");
  const datasource = blocks.find((block) => block.kind === "datasource");
  if (!generator || !datasource) throw new Error("Canonical Prisma schema is missing its generator or datasource.");

  const generated = [
    `generator client {\n  provider = "prisma-client-js"\n  output   = "../../src/generated/${kind}"\n}`,
    "datasource db {\n  provider = \"mysql\"\n  url      = env(\"DATABASE_URL\")\n}",
    ...blocks.filter((block) => block.kind === "enum").map((block) => `${block.kind} ${block.name} {\n${block.body}\n}`),
    ...blocks.filter((block) => block.kind === "model" && models.has(block.name))
      .map((block) => renderModel(block, models, kind === "tenant" && block.name === "Workspace")),
  ].join("\n\n") + "\n";

  return mkdir(dirname(outputPath), { recursive: true }).then(() => writeFile(outputPath, generated, "utf8"));
}

await Promise.all([
  renderSchema("central", resolve(root, "central/schema.prisma"), centralModels),
  renderSchema("tenant", resolve(root, "tenant/schema.prisma"), tenantModels),
]);

console.info("Generated central and tenant Prisma schemas from prisma/schema.prisma.");
