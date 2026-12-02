"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { apiRequest } from "@/lib/api";
import { CompactSelect } from "@/components/compact-select";

type Pillar = {
  name: string;
  purpose: string;
  sharePercent: number;
  topics: string[];
  formats: string[];
};

type Strategy = {
  businessUnderstanding: {
    summary: string;
    audience: string;
    industryFit: string;
    assumptions: string[];
    informationGaps: string[];
  };
  pillars: Pillar[];
  funnelDistribution: Array<{ stage: string; sharePercent: number; rationale: string }>;
  industryRecommendations: string[];
  recommendedFormats: Array<{ format: string; reason: string }>;
  weeklyPlan: Array<{
    day: string;
    platform: string;
    format: string;
    objective: string;
    pillar: string;
    topic: string;
    creativeBrief: string;
  }>;
  monthlyPlan: Array<{ week: number; focus: string; objective: string; topics: string[] }>;
  captionDirection: {
    voice: string;
    writingPrinciples: string[];
    captionStructure: string;
    callToActionGuidance: string;
    creativeDirection: string;
  };
  campaignOpportunities: Array<{ name: string; objective: string; concept: string }>;
  seasonalOpportunities: Array<{ name: string; date: string; reason: string }>;
  restrictedCategories: string[];
  marketingObjectives: Array<{ objective: string; kpis: string[]; measurementNote: string }>;
};

type StrategyVersion = {
  id: string;
  version: number;
  strategyJson: Strategy;
  validationJson: { passed?: boolean; warnings?: string[]; checks?: string[] };
  provider: string;
  model: string | null;
  status: string;
  createdAt: string;
  approvedAt: string | null;
  validationRuns: Array<{ id: string; stage: string; status: string; reportJson: unknown; createdAt: string }>;
};

type StrategyResponse = {
  brand: { id: string; name: string; profile: { industry: string | null } | null };
  strategy: { status: string; cadencePerWeek: number; currentVersion: number } | null;
  latestVersion: StrategyVersion | null;
  versions: StrategyVersion[];
  latestJob: { id: string; status: string; stage: string; error: string | null; createdAt: string; completedAt: string | null } | null;
};

const strategyFormats = [
  "post", "carousel", "story", "poster", "brochure", "flyer", "thumbnail", "video",
  "linkedin-banner", "pinterest-pin", "facebook-cover", "business-card", "festival-greeting", "offer-sale",
] as const;

export function ContentStrategyClient({
  embedded = false,
  refreshSignal,
  onDirectionUpdated,
  onGenerationStatusChange,
}: {
  embedded?: boolean;
  refreshSignal?: number;
  onDirectionUpdated?: () => void | Promise<void>;
  onGenerationStatusChange?: (active: boolean, error: string | null) => void;
}) {
  const [data, setData] = useState<StrategyResponse | null>(null);
  const [draft, setDraft] = useState<Strategy | null>(null);
  const [cadence, setCadence] = useState(3);
  const [editing, setEditing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const directionVersionRef = useRef<string | null | undefined>(undefined);
  const loadSequenceRef = useRef(0);

  const load = useCallback(async (quiet = false) => {
    const requestSequence = ++loadSequenceRef.current;
    if (!quiet) setLoading(true);
    try {
      const result = await apiRequest<StrategyResponse>("/api/content-strategy", { cache: "no-store" });
      if (requestSequence !== loadSequenceRef.current) return;
      const directionVersion = result.latestVersion ? `${result.latestVersion.id}:${result.latestVersion.status}` : null;
      const previousDirectionVersion = directionVersionRef.current;
      directionVersionRef.current = directionVersion;
      setData(result);
      setCadence(result.strategy?.cadencePerWeek ?? result.latestVersion?.strategyJson.weeklyPlan.length ?? 3);
      setDraft(result.latestVersion?.strategyJson ?? null);
      setError("");
      const jobActive = result.latestJob?.status === "QUEUED" || result.latestJob?.status === "RUNNING";
      onGenerationStatusChange?.(
        jobActive,
        result.latestJob?.status === "FAILED" ? result.latestJob.error ?? "Fresh strategy generation failed." : null,
      );
      if (embedded && previousDirectionVersion !== undefined && previousDirectionVersion !== directionVersion) {
        await onDirectionUpdated?.();
      }
    } catch (requestError) {
      if (requestSequence === loadSequenceRef.current) {
        setError(requestError instanceof Error ? requestError.message : "Could not load the content strategy.");
      }
    } finally {
      if (requestSequence === loadSequenceRef.current) setLoading(false);
    }
  }, [embedded, onDirectionUpdated, onGenerationStatusChange]);

  useEffect(() => {
    const timer = window.setTimeout(() => { void load(); }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  useEffect(() => {
    if (!embedded || refreshSignal === undefined || refreshSignal === 0) return;
    const timer = window.setTimeout(() => { void load(true); }, 0);
    return () => window.clearTimeout(timer);
  }, [embedded, load, refreshSignal]);

  const jobActive = data?.latestJob?.status === "QUEUED" || data?.latestJob?.status === "RUNNING";
  useEffect(() => {
    if (!jobActive && !embedded) return;
    const timer = window.setInterval(() => { void load(true); }, jobActive ? 5_000 : 30_000);
    return () => window.clearInterval(timer);
  }, [embedded, jobActive, load]);

  const pillarTotal = useMemo(
    () => draft?.pillars.reduce((sum, pillar) => sum + pillar.sharePercent, 0) ?? 0,
    [draft],
  );

  async function generate() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await apiRequest("/api/content-strategy/generate", {
        method: "POST",
        body: JSON.stringify({ cadencePerWeek: cadence }),
      });
      setNotice("Strategy generation is queued. The result will be saved as a draft for review.");
      await load(true);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not queue strategy generation.");
    } finally {
      setBusy(false);
    }
  }

  async function saveEdits() {
    if (!data?.latestVersion || !draft) return;
    if (pillarTotal !== 100) {
      setError("Adjust pillar percentages so they total 100 before saving.");
      return;
    }
    if (draft.weeklyPlan.length !== cadence) {
      setError("The weekly plan must match the selected publishing cadence. Regenerate to change cadence.");
      return;
    }
    if (new Set(draft.weeklyPlan.map((item) => item.format)).size < Math.min(cadence, 3)) {
      setError(`Use at least ${Math.min(cadence, 3)} different formats in the weekly plan.`);
      return;
    }
    const topics = draft.weeklyPlan.map((item) => item.topic.trim().toLowerCase().replace(/\s+/g, " "));
    if (new Set(topics).size !== topics.length) {
      setError("Give each planned post a distinct topic.");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await apiRequest(`/api/content-strategy/versions/${encodeURIComponent(data.latestVersion.id)}`, {
        method: "PUT",
        body: JSON.stringify({ cadencePerWeek: cadence, strategy: draft }),
      });
      setEditing(false);
      setNotice("Your edits were saved as a new strategy version. Review and approve it when ready.");
      await load(true);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not save your strategy edits.");
    } finally {
      setBusy(false);
    }
  }

  async function approve() {
    if (!data?.latestVersion) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await apiRequest(`/api/content-strategy/versions/${encodeURIComponent(data.latestVersion.id)}/approve`, { method: "POST" });
      setNotice("Strategy approved. New content generation will use this strategy as guidance.");
      await load(true);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not approve this strategy.");
    } finally {
      setBusy(false);
    }
  }

  async function pause() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await apiRequest("/api/content-strategy/pause", { method: "POST" });
      setNotice("The strategy is paused. It will no longer guide new content generation.");
      await load(true);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not pause the strategy.");
    } finally {
      setBusy(false);
    }
  }

  function updatePillarShare(index: number, sharePercent: number) {
    setDraft((current) => current ? ({
      ...current,
      pillars: current.pillars.map((pillar, pillarIndex) =>
        pillarIndex === index ? { ...pillar, sharePercent } : pillar,
      ),
    }) : current);
  }

  function updateWeeklyPost(index: number, changes: Partial<Strategy["weeklyPlan"][number]>) {
    setDraft((current) => current ? ({
      ...current,
      weeklyPlan: current.weeklyPlan.map((item, itemIndex) =>
        itemIndex === index ? { ...item, ...changes } : item,
      ),
    }) : current);
  }

  const version = data?.latestVersion;
  const strategy = draft;

  return (
    <section className={`dashboard-content content-strategy-page${embedded ? " content-strategy-embedded" : ""}`}>
      {!embedded && <>
        <p className="eyebrow">Brand planning</p>
        <div className="dashboard-tools-heading content-strategy-heading">
          <div>
            <h1>Content Strategy</h1>
            <p className="dashboard-lead">A reviewable publishing direction built from your Brand Kit, goals, audience, and available evidence.</p>
          </div>
          {data?.brand && <span className="strategy-brand-label">{data.brand.name}{data.brand.profile?.industry ? ` · ${data.brand.profile.industry}` : ""}</span>}
        </div>
      </>}

      {error && <div className="notice notice-error" role="alert"><p>{error}</p></div>}
      {notice && <div className="notice notice-gold" role="status"><p>{notice}</p></div>}
      {loading && <p className="loading-label">Loading your content strategy…</p>}

      {!loading && data && !version && (embedded
        ? <section className="strategy-compact strategy-compact-empty">
          <div><span className="card-kicker">Publishing direction</span><h2>Set a direction for your content</h2></div>
          <p>{jobActive
            ? data.latestJob?.stage
            : data.latestJob?.status === "FAILED"
              ? data.latestJob.error ?? "Strategy generation failed. Try again."
              : "Generate a short weekly plan from your brand, audience, and available competitor evidence."}</p>
          <button className="button button-gold" type="button" onClick={() => void generate()} disabled={busy || jobActive}>
            {jobActive ? "Generating…" : busy ? "Queueing…" : data.latestJob?.status === "FAILED" ? "Try again" : "Generate direction"}
          </button>
        </section>
        : <section className="section-empty-state content-strategy-empty">
          <h2>{jobActive ? "Preparing your first strategy" : "Your brand strategy is not ready yet"}</h2>
          <p>{jobActive
            ? data.latestJob?.stage
            : data.latestJob?.status === "FAILED"
              ? data.latestJob.error ?? "Generation did not complete. Check your AI provider configuration and try again."
              : "Complete the Brand Kit and profile, then generate a strategy tailored to your business."}</p>
          <label className="strategy-cadence-control">
            Posts per week
            <select value={cadence} onChange={(event) => setCadence(Number(event.target.value))} disabled={busy || jobActive}>
              {[1, 2, 3, 4, 5, 6, 7].map((value) => <option key={value} value={value}>{value}</option>)}
            </select>
          </label>
          <button className="button button-gold" type="button" onClick={() => void generate()} disabled={busy || jobActive}>
            {jobActive ? "Generating…" : busy ? "Queueing…" : data.latestJob?.status === "FAILED" ? "Retry strategy generation" : "Generate content strategy"}
          </button>
        </section>
      )}

      {!loading && data && version && strategy && (
        <>
          {embedded && !editing && <section className="strategy-compact" aria-label="Publishing direction">
            <div className="strategy-compact-head">
              <div className="strategy-compact-title"><span className="card-kicker">Publishing direction</span><h2>{data.brand.name}</h2></div>
              <div className="strategy-compact-actions">
                <span className={`strategy-status strategy-status-${version.status.toLowerCase()}`}>{version.status.toLowerCase()}</span>
                <button className="button button-outline" type="button" onClick={() => setEditing(true)} disabled={busy || jobActive}>Edit direction</button>
                <button className="button button-outline" type="button" onClick={() => void generate()} disabled={busy || jobActive}>
                  {jobActive ? "Generating…" : busy ? "Queueing…" : "Refresh direction"}
                </button>
                {version.status !== "APPROVED" && version.status !== "SUPERSEDED" &&
                  <button className="button button-gold" type="button" onClick={() => void approve()} disabled={busy || jobActive}>{version.status === "PAUSED" ? "Resume plan" : "Approve plan"}</button>}
              </div>
            </div>
            <p className="strategy-compact-summary">{strategy.businessUnderstanding.summary.length > 360 ? `${strategy.businessUnderstanding.summary.slice(0, 359).trimEnd()}…` : strategy.businessUnderstanding.summary}</p>
            <div className="strategy-compact-pillars">
              {strategy.pillars.slice(0, 3).map((pillar) => <div key={pillar.name}>
                <strong>{pillar.name}</strong><span>{pillar.sharePercent}% · {pillar.formats.slice(0, 2).join(", ")}</span>
              </div>)}
            </div>
            {strategy.weeklyPlan.length > 0 && <div className="strategy-compact-week">
              {strategy.weeklyPlan.slice(0, 3).map((item, index) => <article key={`${item.day}-${index}`}>
                <span>{item.day} · {item.format}</span><strong>{item.topic}</strong><small>{item.objective}</small>
              </article>)}
            </div>}
            <p className="strategy-compact-note">{jobActive
              ? data.strategy?.status === "APPROVED"
                ? "A new draft is being prepared. The currently approved direction remains active until you approve it."
                : "A new draft is being prepared from your brand profile and current competitor evidence."
              : version.status === "APPROVED"
              ? "This approved direction guides Autopilot and Campaign drafts."
              : version.status === "PAUSED"
                ? "This direction is paused and will not guide new Autopilot or Campaign drafts."
                : data.strategy?.status === "APPROVED"
                  ? "Your approved direction remains active until you approve this new draft."
                : "Approve this direction to use it in Autopilot and Campaign drafts."}</p>
          </section>}
          {embedded && editing && <section className="strategy-inline-editor" aria-labelledby="strategy-inline-editor-title">
            <header className="strategy-inline-editor-header">
              <div><span className="card-kicker">Publishing direction</span><h2 id="strategy-inline-editor-title">Edit the first three planned posts</h2></div>
              <p>Update each post’s idea, format, goal, and creative direction. Other strategy settings stay unchanged.</p>
            </header>
            <div className="strategy-inline-posts">
              {strategy.weeklyPlan.slice(0, 3).map((item, index) => <fieldset className="strategy-inline-post" key={`${item.day}-${index}`}>
                <legend>{item.day}</legend>
                <label>Post idea<input value={item.topic} onChange={(event) => updateWeeklyPost(index, { topic: event.target.value })} /></label>
                <div className="strategy-inline-fields">
                  <label>Format<CompactSelect aria-label={`Format for ${item.day}`} value={item.format} onChange={(event) => updateWeeklyPost(index, { format: event.target.value })}>
                    {strategyFormats.map((format) => <option key={format} value={format}>{format.replaceAll("-", " ")}</option>)}
                  </CompactSelect></label>
                  <label>Goal<input value={item.objective} onChange={(event) => updateWeeklyPost(index, { objective: event.target.value })} /></label>
                </div>
                <label>Creative direction<textarea rows={3} value={item.creativeBrief} onChange={(event) => updateWeeklyPost(index, { creativeBrief: event.target.value })} /></label>
              </fieldset>)}
            </div>
            <div className="strategy-inline-actions">
              <button className="button button-outline" type="button" onClick={() => { setEditing(false); setDraft(version.strategyJson); setCadence(data.strategy?.cadencePerWeek ?? 3); }}>Cancel</button>
              <button className="button button-gold" type="button" onClick={() => void saveEdits()} disabled={busy || pillarTotal !== 100 || cadence !== strategy.weeklyPlan.length}>
                {busy ? "Saving…" : "Save direction"}
              </button>
            </div>
          </section>}
          {!embedded && <>
          {jobActive && <div className="notice notice-gold" role="status"><p>{data.latestJob?.stage}. Your current version remains available while the new draft is prepared.</p></div>}
          {data.latestJob?.status === "FAILED" && <div className="notice notice-error" role="alert"><p>Latest generation failed: {data.latestJob.error ?? "Unknown error"}</p></div>}
          <section className="strategy-toolbar" aria-label="Strategy controls">
            <div>
              <span className={`strategy-status strategy-status-${version.status.toLowerCase()}`}>{version.status.toLowerCase()}</span>
              <span className="strategy-version-label">Version {version.version} · Generated {new Date(version.createdAt).toLocaleDateString()}</span>
            </div>
            <div className="strategy-actions">
              <label className="strategy-cadence-control">
                Posts per week
                <select value={cadence} onChange={(event) => setCadence(Number(event.target.value))} disabled={busy || jobActive}>
                  {[1, 2, 3, 4, 5, 6, 7].map((value) => <option key={value} value={value}>{value}</option>)}
                </select>
              </label>
              <button className="button button-outline" type="button" onClick={() => void generate()} disabled={busy || jobActive}>
                {jobActive ? "Generating…" : "Regenerate"}
              </button>
              {!editing
                ? <button className="button button-outline" type="button" onClick={() => setEditing(true)} disabled={busy || jobActive}>Edit strategy</button>
                : <>
                  <button className="button button-gold" type="button" onClick={() => void saveEdits()} disabled={busy || pillarTotal !== 100 || cadence !== strategy.weeklyPlan.length}>
                    {busy ? "Saving…" : "Save as new version"}
                  </button>
                  <button className="button button-outline" type="button" onClick={() => { setEditing(false); setDraft(version.strategyJson); setCadence(data.strategy?.cadencePerWeek ?? 3); }}>Cancel</button>
                </>}
              {version.status !== "APPROVED" && version.status !== "SUPERSEDED" &&
                <button className="button button-gold" type="button" onClick={() => void approve()} disabled={busy || editing}>Approve strategy</button>}
              {data.strategy?.status !== "PAUSED" &&
                <button className="button button-outline" type="button" onClick={() => void pause()} disabled={busy}>Pause</button>}
            </div>
          </section>

          <section className="strategy-panel strategy-understanding">
            <div><span className="card-kicker">Business and audience</span><h2>What this strategy is built around</h2></div>
            <p>{strategy.businessUnderstanding.summary}</p>
            <div className="strategy-understanding-grid">
              <div><h3>Audience</h3><p>{strategy.businessUnderstanding.audience}</p></div>
              <div><h3>Industry fit</h3><p>{strategy.businessUnderstanding.industryFit}</p></div>
              {!!strategy.businessUnderstanding.assumptions.length && <div><h3>Assumptions to verify</h3><ul>{strategy.businessUnderstanding.assumptions.map((item, index) => <li key={`${item}-${index}`}>{item}</li>)}</ul></div>}
              {!!strategy.businessUnderstanding.informationGaps.length && <div><h3>Information gaps</h3><ul>{strategy.businessUnderstanding.informationGaps.map((item, index) => <li key={`${item}-${index}`}>{item}</li>)}</ul></div>}
            </div>
          </section>

          <section className="strategy-section">
            <div className="strategy-section-heading"><div><span className="card-kicker">Content mix</span><h2>Recommended pillars</h2></div><span>{pillarTotal}% allocated</span></div>
            <div className="strategy-pillar-grid">
              {strategy.pillars.map((pillar, index) => <article className="strategy-panel strategy-pillar" key={`${pillar.name}-${index}`}>
                <div className="strategy-pillar-heading">
                  <h3>{pillar.name}</h3>
                  {editing
                    ? <label className="strategy-share-input"><input aria-label={`${pillar.name} share percentage`} type="number" min={1} max={100} value={pillar.sharePercent} onChange={(event) => updatePillarShare(index, Number(event.target.value))} /><span>%</span></label>
                    : <strong>{pillar.sharePercent}%</strong>}
                </div>
                <p>{pillar.purpose}</p>
                <div><h4>Topics</h4><ul>{pillar.topics.map((topic, topicIndex) => <li key={`${topic}-${topicIndex}`}>{topic}</li>)}</ul></div>
                <div className="strategy-tag-row">{pillar.formats.map((format) => <span key={format}>{format}</span>)}</div>
              </article>)}
            </div>
            {editing && <p className="strategy-form-hint">Pillar percentages must add up to 100. Editing creates a new version; previous versions remain in history.</p>}
          </section>

          <section className="strategy-panel">
            <div className="strategy-section-heading"><div><span className="card-kicker">Funnel balance</span><h2>Marketing journey</h2></div></div>
            <div className="strategy-funnel-grid">
              {strategy.funnelDistribution.map((item) => <article key={item.stage}>
                <strong>{item.sharePercent}%</strong><h3>{item.stage}</h3><p>{item.rationale}</p>
              </article>)}
            </div>
          </section>

          <section className="strategy-section">
            <div className="strategy-section-heading"><div><span className="card-kicker">Publishing plan</span><h2>Weekly rhythm</h2></div><span>{strategy.weeklyPlan.length} posts each week</span></div>
            <div className="strategy-week-grid">
              {strategy.weeklyPlan.map((item, index) => <article className="strategy-panel strategy-week-item" key={`${item.day}-${index}`}>
                <div className="strategy-week-meta"><strong>{item.day}</strong><span>{item.platform} · {item.format}</span></div>
                <h3>{item.topic}</h3>
                <p>{item.objective}</p>
                <small>{item.pillar}</small>
                <details><summary>Creative brief</summary><p>{item.creativeBrief}</p></details>
                <Link
                  className="strategy-create-link"
                  href={`/dashboard/create?idea=${encodeURIComponent(`${item.objective}\nPillar: ${item.pillar}\nTopic: ${item.topic}\nCreative direction: ${item.creativeBrief}`)}&platform=${encodeURIComponent(item.platform)}&format=${encodeURIComponent(item.format)}`}
                >
                  Create draft
                </Link>
              </article>)}
            </div>
          </section>

          <section className="strategy-section">
            <div className="strategy-section-heading"><div><span className="card-kicker">Monthly direction</span><h2>Four-week plan</h2></div></div>
            <div className="strategy-month-grid">
              {strategy.monthlyPlan.map((week) => <article className="strategy-panel" key={week.week}>
                <span className="strategy-week-number">Week {week.week}</span><h3>{week.focus}</h3><p>{week.objective}</p>
                <ul>{week.topics.map((topic, index) => <li key={`${topic}-${index}`}>{topic}</li>)}</ul>
              </article>)}
            </div>
          </section>

          <section className="strategy-panel strategy-caption-panel">
            <div><span className="card-kicker">Caption and creative direction</span><h2>How content should sound and look</h2></div>
            <p><strong>Voice</strong> · {strategy.captionDirection.voice}</p>
            <p><strong>Caption structure</strong> · {strategy.captionDirection.captionStructure}</p>
            <p><strong>Calls to action</strong> · {strategy.captionDirection.callToActionGuidance}</p>
            <p><strong>Creative direction</strong> · {strategy.captionDirection.creativeDirection}</p>
            <ul>{strategy.captionDirection.writingPrinciples.map((item, index) => <li key={`${item}-${index}`}>{item}</li>)}</ul>
          </section>

          <div className="strategy-detail-grid">
            <section className="strategy-panel"><span className="card-kicker">Industry guidance</span><h2>Recommendations</h2><ul>{strategy.industryRecommendations.map((item, index) => <li key={`${item}-${index}`}>{item}</li>)}</ul><h3>Useful formats</h3><ul>{strategy.recommendedFormats.map((item) => <li key={item.format}><strong>{item.format}</strong> · {item.reason}</li>)}</ul></section>
            <section className="strategy-panel"><span className="card-kicker">Campaigns and events</span><h2>Opportunities to consider</h2><ul>{strategy.campaignOpportunities.map((item) => <li key={item.name}><strong>{item.name}</strong> · {item.objective} {item.concept}<br /><Link className="strategy-create-link" href={`/dashboard/campaigns?name=${encodeURIComponent(item.name)}&goal=${encodeURIComponent(item.concept)}`}>Plan campaign</Link></li>)}</ul>{strategy.seasonalOpportunities.length > 0 && <><h3>Seasonal moments</h3><ul>{strategy.seasonalOpportunities.map((item) => <li key={`${item.name}-${item.date}`}><strong>{item.name}</strong> · {item.date} · {item.reason}</li>)}</ul></>}</section>
            <section className="strategy-panel"><span className="card-kicker">Objectives and measurement</span><h2>What to track</h2>{strategy.marketingObjectives.map((item, index) => <article className="strategy-objective" key={`${item.objective}-${index}`}><h3>{item.objective}</h3><p>{item.kpis.join(" · ")}</p><small>{item.measurementNote}</small></article>)}</section>
            <section className="strategy-panel"><span className="card-kicker">Brand safeguards</span><h2>Restricted categories</h2>{strategy.restrictedCategories.length
              ? <ul>{strategy.restrictedCategories.map((item, index) => <li key={`${item}-${index}`}>{item}</li>)}</ul>
              : <p>No additional restricted categories were identified. Brand voice rules and banned words still apply.</p>}</section>
          </div>

          <section className="strategy-panel strategy-validation-panel">
            <div><span className="card-kicker">Validation history</span><h2>Checks for this version</h2></div>
            {version.validationJson.checks?.length
              ? <ul>{version.validationJson.checks.map((item, index) => <li key={`${item}-${index}`}>{item}</li>)}</ul>
              : <p>Validation details are not available for this version.</p>}
            {version.validationJson.warnings?.map((item, index) => <p className="strategy-warning" key={`${item}-${index}`}>{item}</p>)}
          </section>

          {data.versions.length > 1 && <details className="strategy-history">
            <summary>Strategy versions ({data.versions.length})</summary>
            <ol>{data.versions.map((item) => <li key={item.id}><strong>Version {item.version}</strong><span>{item.status.toLowerCase()} · {new Date(item.createdAt).toLocaleString()} · {item.provider}</span></li>)}</ol>
          </details>}
          </>}
        </>
      )}
    </section>
  );
}
