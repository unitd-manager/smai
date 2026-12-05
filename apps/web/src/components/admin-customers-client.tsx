"use client";

import { useEffect, useState } from "react";
import { apiRequest } from "@/lib/api";
import styles from "./admin-customers-client.module.css";

const subscriptionPlans = [
  { value: "starter", label: "Starter" },
  { value: "pro", label: "Pro" },
  { value: "agency", label: "Agency" },
  { value: "enterprise", label: "Enterprise" },
] as const;

type SubscriptionPlan = typeof subscriptionPlans[number]["value"];
type CustomerWorkspace = {
  id: string;
  name: string;
  status: "ACTIVE" | "SUSPENDED";
  trialStartsAt: string;
  trialEndsAt: string;
  createdAt: string;
  subscription: { plan: string; status: string; updatedAt: string } | null;
  owner: { name: string; email: string } | null;
  trialExpired: boolean;
};

function fetchCustomers() {
  return apiRequest<{ customers: CustomerWorkspace[] }>("/api/admin/customers");
}

function isSubscriptionPlan(value: string): value is SubscriptionPlan {
  return subscriptionPlans.some((plan) => plan.value === value);
}

function requestError(error: unknown) {
  return error instanceof Error ? error.message : "The customer workspace request failed.";
}

function formatDate(value: string) {
  return new Date(value).toLocaleDateString();
}

export function AdminCustomersPanel() {
  const [customers, setCustomers] = useState<CustomerWorkspace[]>([]);
  const [selectedPlans, setSelectedPlans] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [busyWorkspaceId, setBusyWorkspaceId] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let active = true;
    fetchCustomers()
      .then((result) => {
        if (active) setCustomers(result.customers);
      })
      .catch((loadError: unknown) => {
        if (active) setError(requestError(loadError));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, []);

  async function activatePlan(customer: CustomerWorkspace, plan: SubscriptionPlan) {
    if (!window.confirm(`Activate ${plan} for ${customer.name}? This manual action does not process payment.`)) return;
    setBusyWorkspaceId(customer.id);
    setError("");
    setNotice("");
    try {
      const result = await apiRequest<{ subscription: { workspaceId: string; plan: SubscriptionPlan; status: string; updatedAt: string } }>(
        `/api/admin/customers/${encodeURIComponent(customer.id)}/subscription`,
        { method: "PATCH", body: JSON.stringify({ plan }) },
      );
      setCustomers((current) => current.map((item) => item.id === customer.id
        ? { ...item, status: "ACTIVE", subscription: { ...result.subscription } }
        : item));
      setSelectedPlans((current) => ({ ...current, [customer.id]: plan }));
      setNotice(`${customer.name} is active on the ${plan} plan.`);
    } catch (activationError) {
      setError(requestError(activationError));
    } finally {
      setBusyWorkspaceId("");
    }
  }

  return (
    <section className={`dashboard-content ${styles.page}`}>
      <header className={styles.heading}>
        <p className="eyebrow">Admin</p>
        <h1>Customer workspaces</h1>
        <p>Review trial status and manually activate a plan after payment is confirmed.</p>
      </header>
      <aside className={styles.notice} role="note">
        Trial workspaces remain available and read-only after expiry. Activating a plan restores write access; no payment is processed or verified here.
      </aside>
      {error && <p className={styles.error} role="alert">{error}</p>}
      {notice && <p className={styles.success} role="status">{notice}</p>}
      {loading ? (
        <p className={styles.emptyState}>Loading customer workspaces…</p>
      ) : customers.length === 0 ? (
        <p className={styles.emptyState}>No customer workspaces found.</p>
      ) : (
        <div className={styles.list}>
          {customers.map((customer) => {
            const currentPlan = customer.subscription?.status === "active" &&
              isSubscriptionPlan(customer.subscription.plan)
              ? customer.subscription.plan
              : "";
            const selectedPlan = selectedPlans[customer.id] ?? currentPlan;
            const trialEnded = customer.trialExpired;
            const trialLabel = customer.subscription?.status === "active"
              ? "Converted"
              : customer.subscription?.status === "trialing"
                ? `${trialEnded ? "Ended" : "Ends"} ${formatDate(customer.trialEndsAt)}`
                : `Started ${formatDate(customer.trialStartsAt)}`;
            return (
              <article className={styles.customer} key={customer.id}>
                <div className={styles.identity}>
                  <h2>{customer.name}</h2>
                  <p>{customer.owner?.name ?? "Owner not assigned"}</p>
                  {customer.owner?.email && <a href={`mailto:${customer.owner.email}`}>{customer.owner.email}</a>}
                </div>
                <dl className={styles.details}>
                  <div><dt>Workspace</dt><dd>{customer.status === "ACTIVE" ? "Active" : "Suspended"}</dd></div>
                  <div><dt>Subscription</dt><dd>{customer.subscription?.status ?? "Not assigned"} · {customer.subscription?.plan ?? "No plan"}</dd></div>
                  <div><dt>Trial</dt><dd>{trialLabel}</dd></div>
                </dl>
                <div className={styles.controls}>
                  <label htmlFor={`customer-plan-${customer.id}`}>Plan after payment</label>
                  <div>
                    <select
                      id={`customer-plan-${customer.id}`}
                      value={selectedPlan}
                      onChange={(event) => setSelectedPlans((current) => ({ ...current, [customer.id]: event.target.value }))}
                    >
                      <option value="">Choose a plan</option>
                      {subscriptionPlans.map((plan) => <option key={plan.value} value={plan.value}>{plan.label}</option>)}
                    </select>
                    <button
                      type="button"
                      disabled={!selectedPlan || busyWorkspaceId === customer.id}
                      onClick={() => isSubscriptionPlan(selectedPlan) && void activatePlan(customer, selectedPlan)}
                    >
                      {busyWorkspaceId === customer.id ? "Saving…" : currentPlan ? "Update plan" : "Activate plan"}
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
