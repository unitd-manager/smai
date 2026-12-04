export type InboxAutomationKeywordRule = {
  id: string;
  keywords: unknown;
  messageKeywords?: unknown;
  responseText: string;
  linkUrl: string | null;
  commentReplyText?: string | null;
  mediaId?: string | null;
};

function normalizeKeywordText(value: string) {
  return value.normalize("NFKC").toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function matchesKeywords(text: string, keywords: unknown) {
  if (!Array.isArray(keywords)) return false;
  const normalized = ` ${normalizeKeywordText(text)} `;
  return keywords.some((keyword) => {
    if (typeof keyword !== "string") return false;
    const normalizedKeyword = normalizeKeywordText(keyword);
    return normalizedKeyword.length > 0 && normalized.includes(` ${normalizedKeyword} `);
  });
}

export function matchInboxAutomationRule(
  text: string,
  rules: InboxAutomationKeywordRule[],
  eventType: "COMMENT" | "MESSAGE" = "COMMENT",
  mediaId?: string | null,
) {
  const matched = rules.filter((rule) => {
    if (eventType === "MESSAGE") return matchesKeywords(text, rule.messageKeywords);
    if (rule.mediaId && rule.mediaId !== mediaId) return false;
    return matchesKeywords(text, rule.keywords);
  });

  if (eventType === "COMMENT" && mediaId) {
    return matched.find((rule) => rule.mediaId === mediaId) ?? matched.find((rule) => !rule.mediaId);
  }
  return matched.find((rule) => eventType === "MESSAGE" || !rule.mediaId);
}

export function buildKeywordPrivateReply(rule: InboxAutomationKeywordRule) {
  return [`Automated reply: ${rule.responseText.trim()}`, rule.linkUrl?.trim()].filter(Boolean).join(" ");
}

export function buildKeywordPublicCommentReply(rule: InboxAutomationKeywordRule) {
  return rule.commentReplyText?.trim() || null;
}
