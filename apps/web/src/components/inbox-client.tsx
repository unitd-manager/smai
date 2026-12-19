
"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { apiRequest } from "@/lib/api";
import { CompactSelect } from "./compact-select";
import { InboxAutomationPanel } from "./inbox-automation-panel";

type Message = {
  id: string;
  text: string;
  createdAt: string | null;
  senderId: string | null;
  senderName: string | null;
  attachments: Array<{ type: string; url: string | null; name: string | null }>;
};

type Conversation = {
  id: string;
  updatedAt: string | null;
  participants: Array<{ id: string; name: string; isSelf: boolean }>;
  messages: Message[];
};

type InboxAccount = {
  id: string;
  provider: "instagram" | "facebook";
  displayName: string;
  providerAccountId: string;
  conversations: Conversation[];
  error: string | null;
};

type InboxResponse = { accounts: InboxAccount[]; fetchedAt: string };

function formatTime(value: string | null) {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString();
}

function formatConversationTime(value: string | null) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";

  const today = new Date();
  const sameDay =
    date.getFullYear() === today.getFullYear() &&
    date.getMonth() === today.getMonth() &&
    date.getDate() === today.getDate();

  return sameDay
    ? date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : date.toLocaleDateString([], { month: "short", day: "numeric" });
}

function getConversationInitials(name: string) {
  return name
    .split(/[\s._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part.charAt(0))
    .join("")
    .toUpperCase() || "C";
}

function formatClock(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export function InboxClient() {
  const [accounts, setAccounts] = useState<InboxAccount[]>([]);
  const [selectedAccountId, setSelectedAccountId] = useState("");
  const [selectedConversationId, setSelectedConversationId] = useState("");
  const [messageText, setMessageText] = useState("");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [fetchedAt, setFetchedAt] = useState("");
  const [activeTab, setActiveTab] = useState<"messages" | "automation">("messages");

  const loadInbox = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    else setRefreshing(true);

    try {
      const response = await apiRequest<InboxResponse>("/api/inbox");
      setAccounts(response.accounts);
      setFetchedAt(response.fetchedAt);

      setSelectedAccountId((current) =>
        response.accounts.some((account) => account.id === current)
          ? current
          : response.accounts[0]?.id ?? ""
      );

      setError("");
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Could not load your conversations."
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void loadInbox(), 0);
    return () => window.clearTimeout(timer);
  }, [loadInbox]);

  useEffect(() => {
    if (activeTab !== "messages") return;

    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void loadInbox(true);
    }, 2 * 60 * 1000);

    return () => window.clearInterval(timer);
  }, [activeTab, loadInbox]);

  const selectedAccount =
    accounts.find((account) => account.id === selectedAccountId) ?? null;

  const fetchedAtClock = fetchedAt ? formatClock(fetchedAt) : "";

  const conversations = useMemo(
    () => selectedAccount?.conversations ?? [],
    [selectedAccount]
  );

  const selectedConversation =
    conversations.find(
      (conversation) => conversation.id === selectedConversationId
    ) ?? conversations[0] ?? null;

  const sortedConversations = useMemo(
    () =>
      [...conversations].sort((a, b) =>
        (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "")
      ),
    [conversations]
  );

  async function sendReply(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!selectedAccount || !selectedConversation || !messageText.trim()) return;

    setSending(true);
    setError("");
    setNotice("");

    try {
      await apiRequest(
        `/api/inbox/${encodeURIComponent(selectedAccount.id)}/${encodeURIComponent(selectedConversation.id)}/reply`,
        {
          method: "POST",
          body: JSON.stringify({ text: messageText }),
        }
      );

      setMessageText("");
      setNotice("Reply sent.");
      await loadInbox(true);
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Could not send your reply."
      );
    } finally {
      setSending(false);
    }
  }

  const anyAccountConnected = accounts.length > 0;
  const accountHasInboxError = selectedAccount?.error;

  return (
    <section className="dashboard-content inbox-page">

      {/* PAGE HEADER */}
      <header className="inbox-page-heading">
        <div className="inbox-heading-copy">
          <h1>Inbox</h1>
          <p className="dashboard-lead">
            Manage Instagram and Facebook conversations in one place.
          </p>
        </div>

        {activeTab === "messages" && (
          <button
            className="button button-gold inbox-refresh-button"
            type="button"
            onClick={() => void loadInbox(true)}
            disabled={loading || refreshing}
          >
            {refreshing ? "Refreshing…" : "Refresh inbox"}
          </button>
        )}
      </header>

      {error && accounts.length > 0 && (
        <p className="form-error" role="alert">{error}</p>
      )}

      {notice && (
        <p className="form-success" role="status">{notice}</p>
      )}

      {/* LOADING AND EMPTY STATES */}
      {loading ? (
        <p className="loading-label">Loading conversations…</p>
      ) : !anyAccountConnected ? (
        <article className="inbox-empty">
          {error ? (
            <>
              <h2>Inbox could not load</h2>
              <p>{error}</p>
              <button
                className="button button-gold"
                type="button"
                onClick={() => void loadInbox()}
                disabled={refreshing}
              >
                Try again
              </button>
            </>
          ) : (
            <>
              <h2>Connect a messaging account</h2>
              <p>
                Connect an Instagram Professional account or a Facebook Page
                to see customer conversations here.
              </p>
              <Link
                className="button button-gold"
                href="/dashboard/social-accounts"
              >
                Open Social Accounts
              </Link>
            </>
          )}
        </article>
      ) : (
        <>
          {/* ACCOUNT SELECTOR */}
          <section className="inbox-account-bar" aria-label="Inbox account">
            <div className="inbox-account-select">
              <span>Connected account</span>

              <CompactSelect
                aria-label="Connected account"
                value={selectedAccountId}
                options={accounts.map((account) => ({
                  value: account.id,
                  label: `${
                    account.provider === "instagram"
                      ? "Instagram"
                      : "Facebook Page"
                  } · ${account.displayName}`,
                }))}
                onValueChange={(accountId) => {
                  setSelectedAccountId(accountId);
                  setSelectedConversationId("");
                  setError("");
                }}
              />
            </div>

            {activeTab === "messages" && fetchedAtClock && (
              <small>Updated {fetchedAtClock}</small>
            )}
          </section>

          {/* MAIN NAVIGATION */}
          <nav className="inbox-tabs" aria-label="Inbox views">
            <button
              type="button"
              aria-pressed={activeTab === "messages"}
              className={activeTab === "messages" ? "is-selected" : ""}
              onClick={() => setActiveTab("messages")}
            >
              Messages
            </button>

            <button
              type="button"
              aria-pressed={activeTab === "automation"}
              className={activeTab === "automation" ? "is-selected" : ""}
              onClick={() => setActiveTab("automation")}
            >
              Automation
            </button>
          </nav>

          {/* AUTOMATION VIEW */}
          {activeTab === "automation" ? (
            <div
              id="inbox-automation-panel"
              role="region"
              aria-label="Inbox automation"
            >
              {selectedAccount && (
                <InboxAutomationPanel
                  key={selectedAccount.id}
                  accountId={selectedAccount.id}
                  provider={selectedAccount.provider}
                  displayName={selectedAccount.displayName}
                />
              )}
            </div>
          ) : accountHasInboxError ? (
            <article
              id="inbox-messages-panel"
              role="region"
              aria-label="Inbox messages"
              className="inbox-empty inbox-permission-card"
            >
              <h2>Inbox access unavailable</h2>
              <p>{accountHasInboxError}</p>
              <p>Reconnect the account and approve messaging access in Meta.</p>

              <Link
                className="button button-gold"
                href={
                  selectedAccount?.provider === "instagram"
                    ? "/dashboard/social-accounts/instagram"
                    : "/dashboard/social-accounts/facebook"
                }
              >
                Review connection
              </Link>
            </article>
          ) : (

            /* MESSAGES WORKSPACE */
            <div
              id="inbox-messages-panel"
              role="region"
              aria-label="Inbox messages"
              className="inbox-workspace"
            >

              {/* LEFT: CONVERSATION LIST */}
              <aside
                className="inbox-conversation-list"
                aria-label="Conversations"
              >
                <div className="inbox-list-heading">
                  <strong>Conversations</strong>
                  <span>{sortedConversations.length}</span>
                </div>

                {!sortedConversations.length ? (
                  <div className="inbox-no-conversations">
                    <strong>No conversations yet</strong>
                    <p>
                      New customer messages will appear here. If you expect
                      messages, review the account’s Meta permissions.
                    </p>

                    <Link
                      href={
                        selectedAccount?.provider === "instagram"
                          ? "/dashboard/social-accounts/instagram"
                          : "/dashboard/social-accounts/facebook"
                      }
                    >
                      Review connection
                    </Link>
                  </div>
                ) : (
                  sortedConversations.map((conversation) => {
                    const latest = conversation.messages.at(-1);

                    const contact =
                      conversation.participants.find(
                        (participant) => !participant.isSelf
                      )?.name ?? "Contact";

                    return (
                      <button
                        type="button"
                        key={conversation.id}
                        className={`inbox-conversation ${
                          selectedConversation?.id === conversation.id
                            ? "is-selected"
                            : ""
                        }`}
                        onClick={() =>
                          setSelectedConversationId(conversation.id)
                        }
                      >
                        <span className="inbox-conversation-avatar" aria-hidden="true">
                          {getConversationInitials(contact)}
                        </span>
                        <span className="inbox-conversation-copy">
                          <span className="inbox-conversation-topline">
                            <strong>{contact}</strong>
                            <time>{formatConversationTime(conversation.updatedAt)}</time>
                          </span>
                          <span className="inbox-conversation-preview">
                            {latest?.text ||
                              (latest?.attachments.length
                                ? "Attachment"
                                : "No message text")}
                          </span>
                        </span>
                      </button>
                    );
                  })
                )}
              </aside>

              {/* RIGHT: CHAT WINDOW */}
              <section
                className="inbox-thread"
                aria-label="Conversation messages"
              >
                {selectedConversation ? (
                  <>
                    <header>
                      <div>
                        <h2>
                          {selectedConversation.participants.find(
                            (participant) => !participant.isSelf
                          )?.name ?? "Conversation"}
                        </h2>
                        <p>{selectedAccount?.displayName}</p>
                      </div>

                      <span>
                        {selectedAccount?.provider === "instagram"
                          ? "Instagram Direct"
                          : "Facebook Messenger"}
                      </span>
                    </header>

                    {/* CHAT HISTORY */}
                    <div className="inbox-message-list">
                      {selectedConversation.messages.length ? (
                        selectedConversation.messages.map((message) => {
                          const isOwn =
                            message.senderId ===
                            selectedAccount?.providerAccountId;

                          return (
                            <article
                              key={message.id}
                              className={`inbox-message ${
                                isOwn ? "is-own" : ""
                              }`}
                            >
                              {!isOwn && message.senderName && (
                                <strong>{message.senderName}</strong>
                              )}

                              {message.text && <p>{message.text}</p>}

                              {message.attachments.map(
                                (attachment, index) =>
                                  attachment.url ? (
                                    <a
                                      key={`${message.id}-${index}`}
                                      href={attachment.url}
                                      target="_blank"
                                      rel="noreferrer"
                                    >
                                      Open{" "}
                                      {attachment.name ?? attachment.type}
                                    </a>
                                  ) : (
                                    <span key={`${message.id}-${index}`}>
                                      {attachment.name ?? attachment.type}
                                    </span>
                                  )
                              )}

                              <time>{formatTime(message.createdAt)}</time>
                            </article>
                          );
                        })
                      ) : (
                        <p className="inbox-no-conversations">
                          No messages in this conversation yet.
                        </p>
                      )}
                    </div>

                    {/* REPLY BOX */}
                    <form
                      className="inbox-reply-form"
                      onSubmit={(event) => void sendReply(event)}
                    >
                      <textarea
                        aria-label="Write a reply"
                        rows={3}
                        maxLength={2000}
                        placeholder="Write a reply…"
                        value={messageText}
                        onChange={(event) =>
                          setMessageText(event.target.value)
                        }
                      />

                      <div>
                        <small>
                          Replies are subject to Meta’s messaging rules and
                          reply window.
                        </small>

                        <button
                          className="button button-gold"
                          type="submit"
                          disabled={sending || !messageText.trim()}
                        >
                          {sending ? "Sending…" : "Send reply"}
                        </button>
                      </div>
                    </form>
                  </>
                ) : (
                  <div className="inbox-no-conversations">
                    Choose a conversation to view messages.
                  </div>
                )}
              </section>
            </div>
          )}
        </>
      )}
    </section>
  );
}
