import assert from "node:assert/strict";
import test from "node:test";
import {
  buildKeywordPrivateReply,
  buildKeywordPublicCommentReply,
  matchInboxAutomationRule,
} from "../src/services/inbox-automation-rules.js";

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

test("matches separate DM keywords and scopes comment rules to the selected post", () => {
  const rules = [
    {
      id: "general",
      keywords: ["link"],
      messageKeywords: ["link", "details"],
      responseText: "Here is the product link.",
      linkUrl: "https://example.org/item",
      commentReplyText: "Check your DMs.",
    },
    {
      id: "video",
      keywords: ["link"],
      messageKeywords: [],
      responseText: "Here is the video link.",
      linkUrl: "https://example.org/video",
      commentReplyText: "Check your DMs for the video.",
      mediaId: "video-123",
    },
  ];

  assert.equal(matchInboxAutomationRule("LINK please", rules, "MESSAGE")?.id, "general");
  assert.equal(matchInboxAutomationRule("send me details", rules, "MESSAGE")?.id, "general");
  assert.equal(matchInboxAutomationRule("link", rules, "COMMENT", "video-123")?.id, "video");
  assert.equal(matchInboxAutomationRule("link", rules, "COMMENT", "other-video")?.id, "general");
  assert.equal(matchInboxAutomationRule("blink", rules, "MESSAGE"), undefined);
});

test("builds the private link DM and separate public comment response", () => {
  const rule = {
    id: "link",
    keywords: ["link"],
    messageKeywords: ["link"],
    responseText: "Here is the link.",
    linkUrl: "https://example.org/item",
    commentReplyText: "Check your DMs for the link.",
  };

  assert.equal(buildKeywordPrivateReply(rule), "Automated reply: Here is the link. https://example.org/item");
  assert.equal(buildKeywordPublicCommentReply(rule), "Check your DMs for the link.");
  assert.equal(buildKeywordPublicCommentReply({ ...rule, commentReplyText: "  " }), null);
});
