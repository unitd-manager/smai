"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiRequest } from "@/lib/api";
import { ContentStrategyClient } from "@/components/content-strategy-client";

type Recommendation = {
  title: string;
  explanation: string;
};

type WeeklyPlanItem = {
  day: string;
  platform: string;
  format: string;
  objective: string;
  pillar: string;
  topic: string;
  creativeBrief: string;
};

type BrainResponse = {
  brand: { name: string; industry: string | null };
  strategy: string[];
  publishingDirection: {
    version: number;
    status: "APPROVED" | "DRAFT" | "PAUSED";
    weeklyPlan: WeeklyPlanItem[];
  } | null;
  approvedStrategy: {
    version: number;
    cadencePerWeek: number;
    pillars: Array<{ name: string; purpose: string; formats: string[] }>;
    weeklyPlan: WeeklyPlanItem[];
    formats: string[];
    marketingObjectives: Array<{ objective: string; kpis: string[]; measurementNote: string }>;
    voice: string | null;
  } | null;
  content: { formats: string[]; gaps: string[] };
  competitors: {
    entries: string[];
    status: string;
    insights: Array<{
      name: string;
      category: string;
      analyzedAt: string | null;
      summary: string | null;
      opportunities: string[];
      evidence: string[];
      dataLimits: string[];
    }>;
  };
  recommendations: Recommendation[];
};

function conciseText(value: string, limit: number) {
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text;
}

export function MarketingBrainClient() {
  const [data, setData] = useState<BrainResponse | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [generationActive, setGenerationActive] = useState(false);
  const [refreshSignal, setRefreshSignal] = useState(0);
  const generatedOnOpen = useRef(false);
  const loadSequenceRef = useRef(0);

  const load = useCallback(async () => {
    const requestSequence = ++loadSequenceRef.current;
    try {
      const result = await apiRequest<BrainResponse>("/api/marketing-brain", { cache: "no-store" });
      if (requestSequence !== loadSequenceRef.current) return;
      setError("");
      setData(result);
    } catch (requestError) {
      if (requestSequence === loadSequenceRef.current) {
        setError(requestError instanceof Error ? requestError.message : "Could not load marketing recommendations.");
      }
    } finally {
      if (requestSequence === loadSequenceRef.current) setLoading(false);
    }
  }, []);

  const generateFreshIdeas = useCallback(async () => {
    setRefreshing(true);
    setError("");
    try {
      await apiRequest("/api/content-strategy/generate", {
        method: "POST",
        body: JSON.stringify({}),
      });
      setError("");
      setGenerationActive(true);
      setRefreshSignal((current) => current + 1);
      await load();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not generate fresh marketing ideas.");
    } finally {
      setRefreshing(false);
    }
  }, [load]);

  useEffect(() => {
    const timer = window.setTimeout(() => { void load(); }, 0);
    return () => {
      window.clearTimeout(timer);
      loadSequenceRef.current += 1;
    };
  }, [load]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (generatedOnOpen.current) return;
      generatedOnOpen.current = true;
      void generateFreshIdeas();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [generateFreshIdeas]);

  const updateGenerationStatus = useCallback((active: boolean, jobError: string | null) => {
    setGenerationActive(active);
    if (jobError) setError(`Could not create fresh ideas: ${jobError}`);
  }, []);

  const nextMove = data?.recommendations[0];
  const strategy = data?.approvedStrategy;
  const direction = data?.publishingDirection;
  const nextSlot = direction?.weeklyPlan[0] ?? strategy?.weeklyPlan[0];
  const competitor = data?.competitors.insights.find((item) => item.summary || item.evidence.length || item.opportunities.length);

  return (
    <section className="dashboard-content marketing-brain-page">
      <p className="eyebrow">Growth planning</p>
      <div className="dashboard-tools-heading brain-page-heading">
        <div>
          <h1>Marketing Brain</h1>
          <p className="dashboard-lead">One clear content direction, backed by what competitors publish.</p>
        </div>
        <button className="button button-outline" type="button" onClick={() => { void generateFreshIdeas(); }} disabled={loading || refreshing || generationActive}>
          {loading || refreshing ? "Updating…" : generationActive ? "Generating…" : "Refresh"}
        </button>
      </div>
      {error && <div className="notice notice-error" role="alert"><p>{error}</p><button className="button button-outline" type="button" onClick={() => { void generateFreshIdeas(); }}>Try again</button></div>}
      {(refreshing || generationActive) && <div className="notice notice-gold" role="status"><p>
        Generating fresh ideas from your saved brand and competitor data. {data?.approvedStrategy
          ? "Your approved direction stays active until you approve the new draft."
          : "The new direction will be saved as a draft for review."}
      </p></div>}
      {loading && <p className="loading-label">Preparing your next marketing actions…</p>}
      {!loading && data && <>
        <section className="brain-plan-grid" aria-label="Your content direction">
          <article className="brain-next-card">
            <span className="card-kicker">What to publish next</span>
            <h2>{nextSlot?.topic ?? nextMove?.title ?? "Start with one useful post for your audience"}</h2>
            <p>{nextSlot
              ? conciseText(`${nextSlot.objective}. ${nextSlot.creativeBrief}`, 300)
              : conciseText(nextMove?.explanation ?? "Choose one audience need, answer it clearly, and check how people respond.", 300)}</p>
            {nextSlot && <dl className="brain-content-brief">
              <div><dt>Format</dt><dd>{nextSlot.format}</dd></div>
              <div><dt>Channel</dt><dd>{nextSlot.platform}</dd></div>
              <div><dt>Content pillar</dt><dd>{nextSlot.pillar}</dd></div>
            </dl>}
            <p className="brain-inline-note">{direction?.status === "DRAFT"
              ? "This is your latest saved draft. Approve it in Publishing direction before it guides Autopilot and Campaign drafts."
              : direction?.status === "PAUSED"
                ? "This direction is paused and will not guide new Autopilot or Campaign drafts."
                : strategy
                  ? "This approved direction guides Autopilot and Campaign drafts. Review each draft before publishing."
                  : "Approve a brand strategy to carry this direction into Autopilot and Campaign drafts."}</p>
          </article>
          <article className="brain-evidence-card">
            <span className="card-kicker">What competitors are doing</span>
            <h2>{competitor?.name ?? "Public competitor evidence"}</h2>
            {competitor
              ? <p>{competitor.summary ? conciseText(competitor.summary, 300) : "Public posts have been reviewed for visible topics and formats."}</p>
              : <p>No competitor post evidence is available yet. Add competitors and collect their public posts to ground this comparison.</p>}
            {competitor?.evidence.length
              ? <ul>{competitor.evidence.slice(0, 2).map((item, index) => <li key={`${item}-${index}`}>{conciseText(item, 180)}</li>)}</ul>
              : null}
            <div className="brain-try-this">
              <strong>Try this for your brand</strong>
              <p>{conciseText(competitor?.opportunities[0] ?? "Use competitor posts as clues, then adapt the topic and format to your own offer and audience.", 220)}</p>
            </div>
            {competitor?.dataLimits[0] && <small className="brain-evidence-limit">{conciseText(competitor.dataLimits[0], 180)}</small>}
          </article>
        </section>

        <ContentStrategyClient
          embedded
          refreshSignal={refreshSignal}
          onDirectionUpdated={load}
          onGenerationStatusChange={updateGenerationStatus}
        />
      </>}
    </section>
  );
}
