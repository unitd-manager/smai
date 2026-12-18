"use client";

import { useCallback, useEffect, useState } from "react";
import { apiRequest } from "@/lib/api";

type AutomationRule = {
  id: string;
  name: string;
  keywords: unknown;
  messageKeywords: unknown;
  responseText: string;
  linkUrl: string | null;
  commentReplyText: string | null;
  mediaId: string | null;
  enabled: boolean;
  createdAt: string;
};

type InstagramPostChoice = {
  id: string;
  caption: string;
  mediaType: string;
};

type AutomationEvent = {
  id: string;
  eventType: string;
  status: string;
  outcome: string | null;
  error: string | null;
  createdAt: string;
};

type AutomationResponse = {
  account: { id: string; provider: "instagram" | "facebook"; providerAccountId: string; displayName: string };
  config: {
    enabled: boolean;
    aiRepliesEnabled: boolean;
    autoOptimizeEnabled: boolean;
    subscriptionStatus: string;
    subscriptionError: string | null;
    lastWebhookAt: string | null;
  };
  webhook: {
    callbackUrl: string | null;
    publicHttps: boolean;
    verifyTokenConfigured: boolean;
    appSecretConfigured: boolean;
    ready: boolean;
  };
  aiConfigured: boolean;
  rules: AutomationRule[];
  analytics: {
    periodDays: number;
    keywordDms: number;
    commentReplies: number;
    aiReplies: number;
    handoffs: number;
    noKeywordMatch: number;
    deliveryFailures: number;
  };
  suggestions: string[];
  recentEvents: AutomationEvent[];
  conversationRetentionDays: number;
};

type InboxAutomationPanelProps = {
  accountId: string;
  provider: "instagram" | "facebook";
  displayName: string;
};

function formattedDate(value: string | null) {
  if (!value) return "Not received yet";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Not received yet" : date.toLocaleString();
}

function outcomeLabel(event: AutomationEvent) {
  if (event.outcome === "COMMENT_AND_DM_SENT") return "Public reply and link DM sent";
  if (event.outcome === "KEYWORD_DM_SENT") return "Keyword DM sent";
  if (event.outcome === "AI_REPLIED") return "AI reply sent";
  if (event.outcome === "HUMAN_HANDOFF") return "Handed to a person";
  if (event.outcome === "NO_MATCH") return "No keyword matched";
  if (event.outcome === "DELIVERY_FAILED" || event.outcome === "PROCESSING_FAILED") return "Reply failed";
  if (event.outcome === "EXPIRED") return "Reply window expired";
  if (event.outcome === "AI_DISABLED") return "AI replies are off";
  if (event.outcome === "DISABLED") return "Automation is off";
  return event.outcome?.replaceAll("_", " ").toLocaleLowerCase() ?? event.status.toLocaleLowerCase();
}

export function InboxAutomationPanel({ accountId, provider, displayName }: InboxAutomationPanelProps) {
  const [data, setData] = useState<AutomationResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [ruleName, setRuleName] = useState("");
  const [keywords, setKeywords] = useState("");
  const [responseText, setResponseText] = useState("");
  const [linkUrl, setLinkUrl] = useState("");
  const [messageKeywords, setMessageKeywords] = useState("");
  const [commentReplyText, setCommentReplyText] = useState("Thanks! Check your DMs for the link.");
  const [mediaSelections, setMediaSelections] = useState<Record<string, string>>({});
  const [ruleFormOpen, setRuleFormOpen] = useState(false);
  const [showAllRules, setShowAllRules] = useState(false);
  const [showAllEvents, setShowAllEvents] = useState(false);
  const [mediaResult, setMediaResult] = useState<{
    accountId: string;
    posts: InstagramPostChoice[];
    error: string;
  } | null>(null);
  const mediaId = mediaSelections[accountId] ?? "";
  const setMediaId = (value: string) => setMediaSelections((current) => ({ ...current, [accountId]: value }));
  const currentMediaResult = mediaResult?.accountId === accountId ? mediaResult : null;
  const instagramPosts = currentMediaResult?.posts ?? [];
  const mediaLoadError = currentMediaResult?.error ?? "";

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await apiRequest<AutomationResponse>(`/api/inbox/automation/${encodeURIComponent(accountId)}`);
      setData(response);
      setError("");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not load Inbox automation.");
    } finally {
      setLoading(false);
    }
  }, [accountId]);

  useEffect(() => {
    if (provider !== "instagram") return;
    let active = true;
    apiRequest<{ posts: InstagramPostChoice[] }>(`/api/listening?accountId=${encodeURIComponent(accountId)}&mediaOnly=true`)
      .then((response) => { if (active) setMediaResult({ accountId, posts: response.posts, error: "" }); })
      .catch((requestError: unknown) => {
        if (active) {
          setMediaResult({
            accountId,
            posts: [],
            error: requestError instanceof Error ? requestError.message : "Could not load recent Instagram posts.",
          });
        }
      });
    return () => { active = false; };
  }, [accountId, provider]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  async function updateSettings(patch: Partial<AutomationResponse["config"]>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await apiRequest(`/api/inbox/automation/${encodeURIComponent(accountId)}/settings`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      setNotice("Automation settings saved.");
      await load();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not save automation settings.");
    } finally {
      setBusy(false);
    }
  }

  async function subscribeAccount() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await apiRequest(`/api/inbox/automation/${encodeURIComponent(accountId)}/subscribe`, { method: "POST" });
      setNotice("Meta accepted the account webhook subscription.");
      await load();
    } catch (requestError) {
      const message = requestError instanceof Error ? requestError.message : "Could not subscribe this account.";
      await load();
      setError(message);
    } finally {
      setBusy(false);
    }
  }

  async function createRule(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    const body = {
      name: ruleName,
      keywords: keywords.split(",").map((keyword) => keyword.trim()).filter(Boolean),
      messageKeywords: messageKeywords.split(",").map((keyword) => keyword.trim()).filter(Boolean),
      responseText,
      commentReplyText,
      ...(mediaId.trim() ? { mediaId: mediaId.trim() } : {}),
      ...(linkUrl.trim() ? { linkUrl: linkUrl.trim() } : {}),
    };
    try {
      await apiRequest(`/api/inbox/automation/${encodeURIComponent(accountId)}/rules`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      setRuleName("");
      setKeywords("");
      setMessageKeywords("");
      setResponseText("");
      setLinkUrl("");
      setCommentReplyText("Thanks! Check your DMs for the link.");
      setMediaId("");
      setRuleFormOpen(false);
      setNotice("Keyword rule added.");
      await load();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not add the keyword rule.");
    } finally {
      setBusy(false);
    }
  }

  async function updateRule(ruleId: string, enabled: boolean) {
    setBusy(true);
    setError("");
    try {
      await apiRequest(`/api/inbox/automation/rules/${encodeURIComponent(ruleId)}`, {
        method: "PATCH",
        body: JSON.stringify({ enabled }),
      });
      await load();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not update the keyword rule.");
    } finally {
      setBusy(false);
    }
  }

  async function deleteRule(ruleId: string) {
    if (!window.confirm("Delete this keyword rule?")) return;
    setBusy(true);
    setError("");
    try {
      await apiRequest(`/api/inbox/automation/rules/${encodeURIComponent(ruleId)}`, { method: "DELETE" });
      setNotice("Keyword rule deleted.");
      await load();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not delete the keyword rule.");
    } finally {
      setBusy(false);
    }
  }

  if (loading && !data) return <p className="loading-label">Loading automation settings…</p>;
  if (!data) {
    return <article className="inbox-empty"><h2>Automation settings unavailable</h2><p>{error || "Could not load this account’s automation settings."}</p><button className="button button-gold" type="button" onClick={() => void load()}>Try again</button></article>;
  }

  const webhookReady = data.webhook.ready && data.config.subscriptionStatus === "SUBSCRIBED";
  const needsSetup = !webhookReady;
  const analytics = data.analytics;
  const visibleRules = showAllRules ? data.rules : data.rules.slice(0, 3);
  const visibleEvents = showAllEvents ? data.recentEvents : data.recentEvents.slice(0, 5);

  return (
    <div className="inbox-automation">
      {error && <p className="form-error" role="alert">{error}</p>}
      {notice && <p className="form-success" role="status">{notice}</p>}

      <section className="inbox-automation-status">
        <div>
          <p className="inbox-automation-kicker">Connected account</p>
          <h2>{displayName}</h2>
          <p>{data.config.enabled
            ? "Automation is active for this account."
            : webhookReady
              ? "Connection ready. Choose which replies to automate."
              : "Connect Meta to start automating replies."}</p>
        </div>
        <span className={`inbox-automation-state ${data.config.enabled ? "is-active" : webhookReady ? "is-ready" : ""}`}>
          <i aria-hidden="true" />
          {data.config.enabled ? "Automation on" : webhookReady ? "Ready to enable" : "Setup required"}
        </span>
      </section>

      <details className="inbox-automation-card inbox-automation-setup" open={needsSetup}>
        <summary className="inbox-automation-setup-summary">
          <span><strong>Meta connection</strong><small>{webhookReady ? "Webhook and account subscription are ready" : "Finish setup to receive comments and messages"}</small></span>
          <span className={`inbox-automation-state ${webhookReady ? "is-ready" : ""}`}>{webhookReady ? "Connected" : "Setup required"}</span>
        </summary>
        <div className="inbox-automation-setup-body">
          <div className="inbox-automation-card-heading">
            <h3>Connection checklist</h3>
            <button className="button button-outline" type="button" onClick={() => void load()} disabled={busy || loading}>Refresh status</button>
          </div>
          <div className="inbox-automation-readiness">
            <div><span className={data.webhook.publicHttps ? "is-ready" : ""} />Public HTTPS URL</div>
            <div><span className={data.webhook.verifyTokenConfigured ? "is-ready" : ""} />Verify token configured</div>
            <div><span className={data.webhook.appSecretConfigured ? "is-ready" : ""} />Meta app secret configured</div>
            <div><span className={data.config.subscriptionStatus === "SUBSCRIBED" ? "is-ready" : ""} />Account subscribed</div>
          </div>
          <dl className="inbox-automation-callback">
            <dt>Callback URL</dt>
            <dd><code>{data.webhook.callbackUrl ?? "Set PUBLIC_API_URL in the API environment"}</code></dd>
          </dl>
          <p className="inbox-automation-help">
            In Meta Developers, use this callback and subscribe to{" "}
            <strong>{provider === "instagram" ? "messages and comments" : "messages and feed"}</strong>.
            The verify token and matching app secret must also be configured in the API.
          </p>
          {provider === "instagram"
            ? <p className="inbox-automation-help">Instagram comment replies need comment-management permission. Reconnect after granting new permissions.</p>
            : <p className="inbox-automation-help">Facebook public comment replies need Page engagement permission. Reconnect after granting new permissions.</p>}
          {data.config.subscriptionError && <p className="form-error" role="alert">{data.config.subscriptionError}</p>}
          <div className="inbox-automation-subscribe">
            <span>
              {data.config.lastWebhookAt
                ? `Last event received ${formattedDate(data.config.lastWebhookAt)}`
                : "Waiting for the first event"}
            </span>
            <button
              className="button button-outline"
              type="button"
              onClick={() => void subscribeAccount()}
              disabled={busy || !data.webhook.ready || data.config.subscriptionStatus === "SUBSCRIBED"}
            >
              {data.config.subscriptionStatus === "SUBSCRIBED" ? "Account subscribed" : "Subscribe account"}
            </button>
          </div>
          {needsSetup && <p className="inbox-automation-caution">
            {!data.webhook.publicHttps
              ? "Use a public HTTPS callback, not a local development URL."
              : !data.webhook.verifyTokenConfigured
                ? "Configure META_WEBHOOK_VERIFY_TOKEN in the API and use the same value in Meta."
                : "Configure the matching Meta app secret in the API before subscribing."}
          </p>}
        </div>
      </details>

      <section className="inbox-automation-card inbox-automation-switches">
        <div className="inbox-automation-card-heading">
          <div><h3>Reply behavior</h3><p>Choose how Smai handles comments and messages.</p></div>
        </div>
        <label className="inbox-automation-toggle">
          <input
            type="checkbox"
            checked={data.config.enabled}
            disabled={busy || !webhookReady}
            onChange={(event) => void updateSettings({ enabled: event.target.checked })}
          />
          <span><strong>Enable automation</strong><small>Allow keyword replies and selected AI replies for this account</small></span>
        </label>
        <label className="inbox-automation-toggle">
          <input
            type="checkbox"
            checked={data.config.aiRepliesEnabled}
            disabled={busy || !data.config.enabled || !data.aiConfigured}
            onChange={(event) => void updateSettings({ aiRepliesEnabled: event.target.checked })}
          />
          <span><strong>AI replies to incoming messages</strong><small>{data.aiConfigured ? "Uses your brand details and recent context. Uncertain questions go to a person." : "Set up an AI provider before turning this on."}</small></span>
        </label>
        <details className="inbox-automation-advanced">
          <summary>Advanced reply settings</summary>
          <label className="inbox-automation-toggle">
            <input
              type="checkbox"
              checked={data.config.autoOptimizeEnabled}
              disabled={busy || !data.config.enabled || !data.config.aiRepliesEnabled}
              onChange={(event) => void updateSettings({ autoOptimizeEnabled: event.target.checked })}
            />
            <span><strong>Adapt reply style from performance</strong><small>Adjusts wording using recent results, without changing facts or links.</small></span>
          </label>
        </details>
        <p className="inbox-automation-help">Replies follow Meta’s messaging window. AI replies are identified as automated.</p>
      </section>

      <section className="inbox-automation-card inbox-automation-rules-card">
        <div className="inbox-automation-card-heading">
          <div><h3>Keyword rules</h3><p>Send a saved reply when a comment or message contains a keyword.</p></div>
          <button
            className="button button-outline inbox-automation-add-rule"
            type="button"
            aria-expanded={ruleFormOpen}
            onClick={() => setRuleFormOpen((open) => !open)}
          >
            {ruleFormOpen ? "Close" : "Add rule"}
          </button>
        </div>
        {ruleFormOpen && <form className="inbox-automation-rule-form" onSubmit={(event) => void createRule(event)}>
          <label>Rule name<input value={ruleName} onChange={(event) => setRuleName(event.target.value)} maxLength={120} required placeholder="Product video link" /></label>
          <label>Comment keywords<input value={keywords} onChange={(event) => setKeywords(event.target.value)} placeholder="link, price, details" /></label>
          <label>Message keywords<input value={messageKeywords} onChange={(event) => setMessageKeywords(event.target.value)} placeholder="Where can I buy?" /></label>
          {provider === "instagram" && <label className="inbox-automation-wide-field">Apply comment rule to post/video (optional)
            {instagramPosts.length > 0 ? <select aria-label="Choose a recent Instagram post or video" value={mediaId} onChange={(event) => setMediaId(event.target.value)}>
              <option value="">Any Instagram post</option>
              {instagramPosts.map((post) => <option value={post.id} key={post.id}>{post.mediaType.replaceAll("_", " ")} · {post.caption.trim().slice(0, 70) || post.id}</option>)}
            </select> : <input value={mediaId} onChange={(event) => setMediaId(event.target.value)} maxLength={191} placeholder="Leave empty to match any post" />}
            {mediaLoadError && <small>{mediaLoadError} You can enter the post ID manually.</small>}
          </label>}
          {provider === "facebook" && <label className="inbox-automation-wide-field">Apply comment rule to post ID (optional)<input value={mediaId} onChange={(event) => setMediaId(event.target.value)} maxLength={191} placeholder="Leave empty to match any post" /></label>}
          <label className="inbox-automation-wide-field">Private reply<textarea value={responseText} onChange={(event) => setResponseText(event.target.value)} maxLength={1000} rows={3} required placeholder="Thanks for asking. Here is the link:" /></label>
          <label>Link (optional)<input type="url" inputMode="url" value={linkUrl} onChange={(event) => setLinkUrl(event.target.value)} maxLength={2048} placeholder="https://example.com/product" /></label>
          <label className="inbox-automation-wide-field">Public comment reply<textarea value={commentReplyText} onChange={(event) => setCommentReplyText(event.target.value)} maxLength={500} rows={2} placeholder="Thanks! Check your DMs for the link." /></label>
          <p className="inbox-automation-help">Comments can receive a public reply and private message. Matching messages receive the private reply only.</p>
          <button className="button button-gold" type="submit" disabled={busy || !ruleName.trim() || (!keywords.trim() && !messageKeywords.trim()) || !responseText.trim()}>
            {busy ? "Saving…" : "Save rule"}
          </button>
        </form>}

        {data.rules.length ? <div className="inbox-automation-rules">
          {visibleRules.map((rule) => {
            const commentKeywords = Array.isArray(rule.keywords)
              ? rule.keywords.filter((item): item is string => typeof item === "string")
              : [];
            const messageKeywordsForRule = Array.isArray(rule.messageKeywords)
              ? rule.messageKeywords.filter((item): item is string => typeof item === "string")
              : [];
            return (
              <article key={rule.id} className="inbox-automation-rule">
                <label className="inbox-automation-rule-toggle">
                  <input type="checkbox" checked={rule.enabled} disabled={busy} onChange={(event) => void updateRule(rule.id, event.target.checked)} />
                  <span>
                    <strong>{rule.name}</strong>
                    <small>{[
                      commentKeywords.length ? `Comments: ${commentKeywords.join(", ")}` : "",
                      messageKeywordsForRule.length ? `Messages: ${messageKeywordsForRule.join(", ")}` : "",
                    ].filter(Boolean).join(" · ") || "No keywords"}</small>
                  </span>
                </label>
                <details className="inbox-automation-rule-details">
                  <summary>Reply details</summary>
                  <p><strong>Private reply</strong>{rule.responseText}</p>
                  {rule.linkUrl && <p><strong>Link</strong><a href={rule.linkUrl} target="_blank" rel="noreferrer">{rule.linkUrl}</a></p>}
                  {rule.commentReplyText && <p><strong>Public comment reply</strong>{rule.commentReplyText}</p>}
                  {commentKeywords.length > 0 && <p><strong>Applies to</strong>{rule.mediaId ? `Post ${rule.mediaId}` : "Any post"}</p>}
                </details>
                <button className="inbox-automation-delete" type="button" onClick={() => void deleteRule(rule.id)} disabled={busy}>Delete</button>
              </article>
            );
          })}
          {data.rules.length > 3 && <button className="inbox-automation-show-more" type="button" onClick={() => setShowAllRules((show) => !show)}>
            {showAllRules ? "Show less" : "Show more rules"}
          </button>}
        </div> : <p className="inbox-automation-empty">No keyword rules yet. Add a rule to match comment or message keywords.</p>}
      </section>

      <div className="inbox-automation-lower-grid">
      <section className="inbox-automation-card inbox-automation-performance">
        <div className="inbox-automation-card-heading">
          <div><h3>Performance and suggestions</h3><p>Activity from the last {analytics.periodDays} days</p></div>
        </div>
        <div className="inbox-automation-metrics">
          <article><strong>{analytics.keywordDms}</strong><span>Keyword DMs</span></article>
          <article><strong>{analytics.commentReplies}</strong><span>Public comment replies</span></article>
          <article><strong>{analytics.aiReplies}</strong><span>AI replies</span></article>
          <article><strong>{analytics.handoffs}</strong><span>Human handoffs</span></article>
          <article><strong>{analytics.deliveryFailures}</strong><span>Delivery failures</span></article>
        </div>
        <div className="inbox-automation-insights">
          <h4>Suggestions</h4>
          {data.suggestions.length
            ? <ul>{data.suggestions.map((suggestion) => <li key={suggestion}>{suggestion}</li>)}</ul>
            : <p>Suggestions will appear after the first automation activity.</p>}
          <p>These counts track replies, not sales.</p>
        </div>
      </section>

      <section className="inbox-automation-card inbox-automation-activity">
        <div className="inbox-automation-card-heading">
          <div><h3>Recent activity</h3><p>Recent comment and message automations.</p></div>
        </div>
        {data.recentEvents.length ? <ol className="inbox-automation-events">
          {visibleEvents.map((event) => (
            <li key={event.id} className={event.status === "FAILED" ? "is-error" : ""}>
              <div><strong>{event.eventType === "COMMENT" ? "Comment" : "Direct message"}</strong><span>{outcomeLabel(event)}</span></div>
              <time>{formattedDate(event.createdAt)}</time>
              {event.error && <details className="inbox-automation-event-error"><summary>View error details</summary><p>{event.error}</p></details>}
            </li>
          ))}
        </ol> : <p className="inbox-automation-empty">No activity yet. New matching comments and messages will appear here.</p>}
        {data.recentEvents.length > 5 && <button className="inbox-automation-show-more" type="button" onClick={() => setShowAllEvents((show) => !show)}>
          {showAllEvents ? "Show less" : "Show more activity"}
        </button>}
        <p className="inbox-automation-help">Conversation text is deleted after {data.conversationRetentionDays} days.</p>
      </section>
      </div>
    </div>
  );
}
