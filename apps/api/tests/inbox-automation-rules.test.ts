import assert from "node:assert/strict";
import test from "node:test";
import { matchInboxAutomationRule } from "../src/services/inbox-automation-rules.js";

test("matches the first keyword rule case-insensitively", () => {
  const rules = [
    { id: "disabled", keywords: [], responseText: "No", linkUrl: null },
    { id: "link", keywords: ["pricing", "details"], responseText: "Here you go", linkUrl: "https://example.org/info" },
    { id: "later", keywords: ["details"], responseText: "Other", linkUrl: null },
  ];

  assert.equal(matchInboxAutomationRule("Can I get the DETAILS?", rules)?.id, "link");
  assert.equal(matchInboxAutomationRule("Hello", rules), undefined);
});

test("does not interpret malformed keyword JSON as a match", () => {
  const rules = [
    { id: "invalid", keywords: { keyword: "pricing" }, responseText: "Here", linkUrl: null },
    { id: "empty", keywords: ["  "], responseText: "Here", linkUrl: null },
  ];

  assert.equal(matchInboxAutomationRule("pricing", rules), undefined);
});
