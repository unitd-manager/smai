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
  const needsSetup = !data.webhook.ready;
  const analytics = data.analytics;

  return (
    <div className="inbox-automation">
      {error && <p className="form-error" role="alert">{error}</p>}
      {notice && <p className="form-success" role="status">{notice}</p>}

      <section className="inbox-automation-status">
        <div>
          <p className="inbox-automation-kicker">Account readiness</p>
          <h2>{displayName}</h2>
          <p>Automations stay off until the public Meta callback and account subscription are ready.</p>
        </div>
        <span className={`inbox-automation-state ${data.config.enabled ? "is-active" : webhookReady ? "is-ready" : ""}`}>
          <i aria-hidden="true" />
          {data.config.enabled ? "Automation on" : webhookReady ? "Ready to enable" : "Setup required"}
        </span>
      </section>

      <section className="inbox-automation-card">
        <div className="inbox-automation-card-heading">
          <div><h3>Meta webhook setup</h3><p>Meta needs a public HTTPS callback to deliver new messages and comments.</p></div>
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
          In Meta Developers, add this callback and verify token, then subscribe to{" "}
          <strong>{provider === "instagram" ? "messages and comments" : "messages and feed"}</strong>.
          The matching app secret and <code>META_WEBHOOK_VERIFY_TOKEN</code> belong in the API environment.
        </p>
        {provider === "instagram"
          ? <p className="inbox-automation-help">Instagram comment DMs also require the linked Facebook Page to be connected with messaging permissions. Reconnect accounts if Meta asks you to approve new permissions.</p>
          : <p className="inbox-automation-help">Public Facebook comment replies require Page engagement permission. Reconnect the Page if it was connected before that permission was requested.</p>}
        {data.config.subscriptionError && <p className="form-error" role="alert">{data.config.subscriptionError}</p>}
        <div className="inbox-automation-subscribe">
          <span>
            {data.config.lastWebhookAt
              ? `Last webhook received ${formattedDate(data.config.lastWebhookAt)}`
              : "Waiting for the first webhook event"}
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
            ? "Local development URLs are not public HTTPS callbacks. Use your deployed API or an HTTPS tunnel, then configure the Meta app dashboard."
            : !data.webhook.verifyTokenConfigured
              ? "Set META_WEBHOOK_VERIFY_TOKEN in the API environment and enter the same value in the Meta app dashboard."
              : "Set the matching Meta app secret in the API environment before subscribing this account."}
        </p>}
      </section>

      <section className="inbox-automation-card inbox-automation-switches">
        <div className="inbox-automation-card-heading">
          <div><h3>Reply behavior</h3><p>Turn on only the actions you have configured and reviewed.</p></div>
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
          <span><strong>AI replies to incoming DMs</strong><small>{data.aiConfigured ? "Uses Brand Profile facts and recent conversation context; uncertain questions go to a person" : "Configure a Cloudflare, Groq, or OpenAI text provider first"}</small></span>
        </label>
        <label className="inbox-automation-toggle">
          <input
            type="checkbox"
            checked={data.config.autoOptimizeEnabled}
            disabled={busy || !data.config.enabled || !data.config.aiRepliesEnabled}
            onChange={(event) => void updateSettings({ autoOptimizeEnabled: event.target.checked })}
          />
          <span><strong>Adapt reply style from performance</strong><small>Uses recent reply and handoff counts to adjust clarity. It never changes facts, links, or keyword rules.</small></span>
        </label>
        <p className="inbox-automation-help">AI replies identify themselves as automated. Messages outside Meta’s reply window are not sent.</p>
      </section>

      <section className="inbox-automation-card">
        <div className="inbox-automation-card-heading">
          <div><h3>Keyword replies</h3><p>Match comment or DM keywords to send the exact response and link you configure.</p></div>
        </div>
        <form className="inbox-automation-rule-form" onSubmit={(event) => void createRule(event)}>
          <label>Rule name<input value={ruleName} onChange={(event) => setRuleName(event.target.value)} maxLength={120} required placeholder="Product video link" /></label>
          <label>Comment keywords<input value={keywords} onChange={(event) => setKeywords(event.target.value)} placeholder="link, price, details" /></label>
          <label>DM keywords<input value={messageKeywords} onChange={(event) => setMessageKeywords(event.target.value)} placeholder="link, where can I buy" /></label>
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
          <p className="inbox-automation-help">A matching comment sends the private reply, then posts this public response. Matching DMs receive the private reply only. Replies follow Meta’s messaging windows and permissions.</p>
          <button className="button button-gold" type="submit" disabled={busy || !ruleName.trim() || (!keywords.trim() && !messageKeywords.trim()) || !responseText.trim()}>
            {busy ? "Saving…" : "Add keyword rule"}
          </button>
        </form>

        {data.rules.length ? <div className="inbox-automation-rules">
          {data.rules.map((rule) => (
            <article key={rule.id} className="inbox-automation-rule">
              <label className="inbox-automation-rule-toggle">
                <input type="checkbox" checked={rule.enabled} disabled={busy} onChange={(event) => void updateRule(rule.id, event.target.checked)} />
                <span><strong>{rule.name}</strong><small>{Array.isArray(rule.keywords) ? rule.keywords.filter((item): item is string => typeof item === "string").join(", ") : "No keywords"}</small></span>
              </label>
              <p>{rule.responseText}{rule.linkUrl ? ` ${rule.linkUrl}` : ""}</p>
              {Array.isArray(rule.keywords) && rule.keywords.length > 0 && <small>Comments: {rule.keywords.filter((item): item is string => typeof item === "string").join(", ")}{rule.mediaId ? ` · Post ${rule.mediaId}` : " · Any post"}</small>}
              {Array.isArray(rule.messageKeywords) && rule.messageKeywords.length > 0 && <small>DMs: {rule.messageKeywords.filter((item): item is string => typeof item === "string").join(", ")}</small>}
              {rule.commentReplyText && <small>Public reply: {rule.commentReplyText}</small>}
              <button className="inbox-automation-delete" type="button" onClick={() => void deleteRule(rule.id)} disabled={busy}>Delete</button>
            </article>
          ))}
        </div> : <p className="inbox-automation-empty">No keyword rules yet. Add one to send a private reply with a link.</p>}
      </section>

      <section className="inbox-automation-card">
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
          <p>Meta does not provide conversion attribution here, so these metrics describe message handling—not sales.</p>
        </div>
      </section>

      <section className="inbox-automation-card">
        <div className="inbox-automation-card-heading">
          <div><h3>Recent activity</h3><p>Customer message text is retained for up to {data.conversationRetentionDays} days to support conversation context.</p></div>
        </div>
        {data.recentEvents.length ? <ol className="inbox-automation-events">
          {data.recentEvents.map((event) => (
            <li key={event.id} className={event.status === "FAILED" ? "is-error" : ""}>
              <div><strong>{event.eventType === "COMMENT" ? "Comment" : "Direct message"}</strong><span>{outcomeLabel(event)}</span></div>
              <time>{formattedDate(event.createdAt)}</time>
              {event.error && <p>{event.error}</p>}
            </li>
          ))}
        </ol> : <p className="inbox-automation-empty">No automation events have been received for this account.</p>}
        <p className="inbox-automation-help">Conversation text is deleted after 30 days. Disconnecting the account removes its automation data.</p>
      </section>
    </div>
  );
}
