import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import test from "node:test";

const migrationScript = resolve(process.cwd(), "prisma/migrate-aapanel.mjs");

function runMigration(args: string[], overrides: Record<string, string> = {}) {
  return spawnSync(process.execPath, [migrationScript, ...args], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: {
      ...process.env,
      NODE_ENV: "production",
      TENANT_DATABASE_TARGET: "aapanel",
      AAPANEL_MYSQL_HOST: "127.0.0.1",
      DATABASE_URL: "mysql://release:placeholder@127.0.0.1:3306/smai_legacy",
      CENTRAL_DATABASE_URL: "mysql://release:placeholder@127.0.0.1:3306/smai_central",
      TENANT_DATABASE_ADMIN_URL: "mysql://release:placeholder@127.0.0.1:3306/mysql",
      ...overrides,
    },
  });
}

test("aaPanel migration check validates a separate central target without applying changes", () => {
  const result = runMigration(["--check"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /smai_central/);
});

test("aaPanel migration refuses a central target that matches the legacy source", () => {
  const result = runMigration(["--check"], {
    CENTRAL_DATABASE_URL: "mysql://release:placeholder@127.0.0.1:3306/smai_legacy",
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /separate from the legacy source/);
});

test("aaPanel migration requires an exact database confirmation before applying", () => {
  const result = runMigration(["--apply", "--confirm-database", "wrong_database"]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /exactly match/);
});

test("aaPanel migration refuses database URLs on a different host", () => {
  const result = runMigration(["--check"], {
    CENTRAL_DATABASE_URL: "mysql://release:placeholder@db.example:3306/smai_central",
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /configured aaPanel MySQL host/);
});

test("aaPanel migration accepts loopback aliases and a separate tenant database port", () => {
  const result = runMigration(["--check"], {
    AAPANEL_MYSQL_HOST: "localhost",
    DATABASE_URL: "mysql://release:placeholder@localhost:3306/smai_legacy",
    CENTRAL_DATABASE_URL: "mysql://release:placeholder@localhost:3306/smai_central",
    TENANT_DATABASE_ADMIN_URL: "mysql://release:placeholder@127.0.0.1:3339/mysql",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /smai_central/);
});
