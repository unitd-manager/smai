"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { PlatformIcon } from "@/components/platform-icon";
import { apiRequest } from "@/lib/api";

const platforms = ["Facebook", "Instagram", "LinkedIn", "Twitter", "YouTube", "TikTok"];

type ConnectedAccount = {
  id: string;
  provider: "instagram" | "facebook";
  displayName: string;
  status: string;
  tokenExpiresAt: string | null;
};

type SocialAccountsResponse = {
  accounts: ConnectedAccount[];
  instagramConfigured: boolean;
  facebookConfigured: boolean;
  instagramRedirectUri: string | null;
  facebookRedirectUri: string | null;
  mediaPublishingConfigured: boolean;
  mediaPublishingMessage: string;
};

type SocialAccountsClientProps = { detailPlatform?: "Instagram" | "Facebook Pages" };

export function SocialAccountsClient({ detailPlatform }: SocialAccountsClientProps) {
  const [accounts, setAccounts] = useState<ConnectedAccount[]>([]);
  const [instagramConfigured, setInstagramConfigured] = useState(false);
  const [facebookConfigured, setFacebookConfigured] = useState(false);
  const [instagramRedirectUri, setInstagramRedirectUri] = useState("");
  const [facebookRedirectUri, setFacebookRedirectUri] = useState("");
  const [mediaPublishingConfigured, setMediaPublishingConfigured] = useState(false);
  const [mediaPublishingMessage, setMediaPublishingMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const loadAccounts = useCallback(async () => {
    try {
      const response = await apiRequest<SocialAccountsResponse>("/api/social-accounts");
      setAccounts(response.accounts);
      setInstagramConfigured(response.instagramConfigured);
      setFacebookConfigured(response.facebookConfigured);
      setInstagramRedirectUri(response.instagramRedirectUri ?? "");
      setFacebookRedirectUri(response.facebookRedirectUri ?? "");
      setMediaPublishingConfigured(response.mediaPublishingConfigured);
      setMediaPublishingMessage(response.mediaPublishingMessage);
      setError("");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not load connected accounts.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadAccounts();
      const params = new URLSearchParams(window.location.search);
      const instagramResult = params.get("instagram");
      const facebookResult = params.get("facebook");
      const result = instagramResult ? { platform: "Instagram", status: instagramResult } :
        facebookResult ? { platform: "Facebook", status: facebookResult } : null;
      if (result?.status === "connected") setNotice(`${result.platform} ${result.platform === "Facebook" ? "Pages" : "account"} connected.`);
      if (result?.status === "cancelled") setNotice(`${result.platform} connection was cancelled.`);
      if (result?.status === "failed") setError(`${result.platform} could not be connected. Check the Meta app settings and try again.`);
      if (result) window.history.replaceState({}, "", window.location.pathname);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadAccounts]);

  useEffect(() => {
    function refreshVisibleWorkspace() {
      if (document.visibilityState === "visible") void loadAccounts();
    }
    window.addEventListener("focus", refreshVisibleWorkspace);
    document.addEventListener("visibilitychange", refreshVisibleWorkspace);
    return () => {
      window.removeEventListener("focus", refreshVisibleWorkspace);
      document.removeEventListener("visibilitychange", refreshVisibleWorkspace);
    };
  }, [loadAccounts]);

  const connectedInstagram = accounts.find((account) => account.provider === "instagram" && account.status === "CONNECTED");
  const connectedFacebookPages = accounts.filter((account) => account.provider === "facebook" && account.status === "CONNECTED");

  if (detailPlatform === "Instagram" || detailPlatform === "Facebook Pages") {
    const isFacebook = detailPlatform === "Facebook Pages";
    const providerConfigured = isFacebook ? facebookConfigured : instagramConfigured;
    const connectedAccounts = isFacebook ? connectedFacebookPages : connectedInstagram ? [connectedInstagram] : [];
    const callbackUrl = (isFacebook ? facebookRedirectUri : instagramRedirectUri) ||
      `Callback URL is not configured. Set ${isFacebook ? "FACEBOOK" : "INSTAGRAM"}_REDIRECT_URI_LOCAL when using a local HTTPS tunnel.`;
    return (
      <section className="dashboard-content social-accounts-page social-account-detail-page">
        <Link className="social-account-back" href="/dashboard/social-accounts">Back to social accounts</Link>
        <div className="social-account-detail-heading">
          <PlatformIcon platform={detailPlatform} />
          <div>
            <p className="eyebrow">Account</p>
            <h1>{isFacebook ? "Facebook Pages" : "Instagram"}</h1>
          </div>
        </div>
        <p className="dashboard-lead">{isFacebook
          ? "Manage the Pages connected to publishing."
          : "Connect an Instagram Professional account."}</p>
        {error && <p className="form-error" role="alert">{error}</p>}
        {notice && <p className="form-success" role="status">{notice}</p>}

        <div className="social-account-detail-layout">
          <div className="social-account-detail-main">
            {loading ? (
              <p className="loading-label">Checking connection…</p>
            ) : connectedAccounts.length ? (
              <>
                <div className="social-account-detail-list">
                  {connectedAccounts.map((account) => (
                    <article className="social-account-detail-card" key={account.id}>
                      <div className="social-account-identity">
                        <span className="social-account-connection-dot" aria-hidden="true" />
                        <div>
                          <p className="social-account-connection-label">Connected</p>
                          <h2>{account.displayName}</h2>
                          {account.tokenExpiresAt && <p className="social-account-expiry">Access expires {new Date(account.tokenExpiresAt).toLocaleDateString()}.</p>}
                        </div>
                      </div>
                      <div className="social-account-actions">
                        {!isFacebook && <button className="button button-primary" type="button" disabled={busy || !providerConfigured} onClick={() => void connectAccount("instagram")}>
                          {busy ? "Opening Instagram…" : "Reconnect to enable listening"}
                        </button>}
                        <button className="social-account-disconnect" type="button" disabled={busy} onClick={() => void disconnectAccount(account)}>
                          {busy ? "Disconnecting…" : "Disconnect"}
                        </button>
                      </div>
                    </article>
                  ))}
                </div>
                {isFacebook && (
                  <div className="social-account-add-pages">
                    <button className="button button-primary" type="button" disabled={busy || !providerConfigured} onClick={() => void connectAccount("facebook")}>
                      {busy ? "Opening Facebook…" : "Add or reconnect Pages"}
                    </button>
                    <p>Reconnect to enable listening, or add more Pages in the same sign-in.</p>
                  </div>
                )}
              </>
            ) : (
              <article className="social-account-detail-card social-account-empty-card">
                <div>
                  <p className="social-account-connection-label">{providerConfigured ? "Not connected" : "Setup required"}</p>
                  <h2>{providerConfigured ? `Connect ${isFacebook ? "a Facebook Page" : "Instagram"}` : "Connection setup is incomplete"}</h2>
                  {!providerConfigured && <p>Ask your workspace admin to finish the Meta app setup.</p>}
                </div>
                {providerConfigured && <button className="button button-primary" type="button" disabled={busy} onClick={() => void connectAccount(isFacebook ? "facebook" : "instagram")}>
                  {busy ? `Opening ${isFacebook ? "Facebook" : "Instagram"}…` : `Connect ${isFacebook ? "Facebook Pages" : "Instagram"}`}
                </button>}
              </article>
            )}
            <details className="social-account-technical-details">
              <summary>{providerConfigured ? "Advanced setup" : "Setup requirements"}</summary>
              <div>
                <p>Register this callback URL in your Meta app:</p>
                <code>{callbackUrl}</code>
                {!providerConfigured && <p>Configure the Meta app credentials and social-token encryption key on the API server.</p>}
                {!isFacebook && <p>Instagram accounts must be Professional accounts. In Development mode, add the account as a tester and approve the requested permissions.</p>}
              </div>
            </details>
          </div>

          <aside className="social-account-capabilities" aria-labelledby="social-account-capabilities-title">
            <div className="social-account-capabilities-heading">
              <div>
                <p className="eyebrow">Publishing</p>
                <h2 id="social-account-capabilities-title">Formats</h2>
              </div>
            </div>
            <ul className="social-account-capability-list">
              {isFacebook ? (
                <>
                  <li><span>Text posts</span><strong>Available</strong></li>
                  <li><span>Image posts</span><strong>Up to 10 images</strong></li>
                  <li><span>Video posts</span><strong>Not available</strong></li>
                </>
              ) : (
                <>
                  <li><span>Photo posts</span><strong>Available</strong></li>
                  <li><span>Carousels</span><strong>Available</strong></li>
                  <li><span>Reels</span><strong>Available</strong></li>
                </>
              )}
            </ul>
            <p className="social-account-capability-note">Media must be available at a public HTTPS URL.</p>
            {!mediaPublishingConfigured && <p className="social-account-capability-warning" role="alert">
              {isFacebook ? "Image publishing needs media hosting setup: " : "Publishing needs media hosting setup: "}
              {mediaPublishingMessage || "The API media URL could not be verified."}
            </p>}
          </aside>
        </div>
      </section>
    );
  }

  async function connectAccount(provider: "instagram" | "facebook") {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await apiRequest<{ authorizationUrl: string }>(`/api/social-accounts/${provider}/connect`, {
        method: "POST",
      });
      window.location.assign(response.authorizationUrl);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : `Could not start ${provider} connection.`);
      setBusy(false);
    }
  }

  async function disconnectAccount(account: ConnectedAccount) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await apiRequest(`/api/social-accounts/${encodeURIComponent(account.id)}`, { method: "DELETE" });
      setNotice(`${account.provider === "facebook" ? "Facebook Page" : "Instagram account"} disconnected.`);
      await loadAccounts();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not disconnect social account.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="dashboard-content social-accounts-page">
      <h1>Social Accounts</h1>
      <p className="dashboard-lead">Connect or manage a channel.</p>
      {error && <p className="form-error" role="alert">{error}</p>}
      {notice && <p className="form-success" role="status">{notice}</p>}
      <div className="social-provider-grid">
        {platforms.map((platform) => (
          platform === "Instagram" ? (
            <Link className="social-provider-card social-provider-card-link" href="/dashboard/social-accounts/instagram" key={platform}>
              <PlatformIcon platform={platform} />
              <div>
                <h2>{platform}</h2>
                {connectedInstagram
                  ? <p className="social-provider-status is-connected">Connected as {connectedInstagram.displayName}</p>
                  : <p className="social-provider-status">{loading ? "Checking connection…" : "Not connected"}</p>}
              </div>
              <span className="social-provider-state">{connectedInstagram ? "Manage account" : "Connect account"}</span>
            </Link>
          ) : platform === "Facebook" ? (
            <Link className="social-provider-card social-provider-card-link" href="/dashboard/social-accounts/facebook" key={platform}>
              <PlatformIcon platform={platform} />
              <div>
                <h2>{platform}</h2>
                {connectedFacebookPages.length
                  ? <p className="social-provider-status is-connected">Connected as {connectedFacebookPages.map((account) => account.displayName).join(", ")}</p>
                  : <p className="social-provider-status">{loading ? "Checking connection…" : "Not connected"}</p>}
              </div>
              <span className="social-provider-state">{connectedFacebookPages.length ? "Manage Pages" : "Connect Pages"}</span>
            </Link>
          ) : (
            <article className={`social-provider-card${platform === "TikTok" ? " social-provider-card--tiktok" : ""}`} key={platform}>
              <PlatformIcon platform={platform} />
              <div>
                <h2>{platform}</h2>
              </div>
              <span className="social-provider-state">Coming soon</span>
            </article>
          )
        ))}
      </div>
      {!instagramConfigured && <p className="demo-banner" role="note">To enable Instagram, set the Meta app ID and secret, OAuth callback URL, and token encryption key in the API environment. Use a public HTTPS API URL for live image publishing.</p>}
      {instagramConfigured && !mediaPublishingConfigured && <p className="demo-banner" role="alert">Instagram is connected, but publishing is blocked: {mediaPublishingMessage || "The API media URL is not reachable."}</p>}
      {instagramConfigured && mediaPublishingConfigured && <p className="demo-banner" role="note">Facebook Pages support text and image posts. Page insights are not available yet.</p>}
    </section>
  );
}
