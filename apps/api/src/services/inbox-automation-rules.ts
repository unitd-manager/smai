export type InboxAutomationKeywordRule = {
  id: string;
  keywords: unknown;
  responseText: string;
  linkUrl: string | null;
};

export function matchInboxAutomationRule(text: string, rules: InboxAutomationKeywordRule[]) {
  const normalized = text.toLocaleLowerCase();
  return rules.find((rule) => Array.isArray(rule.keywords) && rule.keywords.some((keyword) =>
    typeof keyword === "string" && keyword.trim() &&
    normalized.includes(keyword.trim().toLocaleLowerCase()),
  ));
}
