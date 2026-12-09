import assert from "node:assert/strict";
import test from "node:test";
import { normalizeMysqlHost } from "../src/services/mysql-host.js";

test("normalizes localhost to the IPv4 loopback address", () => {
  assert.equal(normalizeMysqlHost("localhost"), "127.0.0.1");
  assert.equal(normalizeMysqlHost("127.0.0.1"), "127.0.0.1");
});

test("does not normalize non-loopback hosts", () => {
  assert.equal(normalizeMysqlHost("db.example.com"), "db.example.com");
});
