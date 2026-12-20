
"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { apiRequest, postsUpdatedEvent } from "@/lib/api";

type AnalyticsPost = {
  id: string;
  title: string | null;
  targets: Array<{
    platform: string;
    status: string;
    publishedAt: string | null;
    publishingMode: "live" | "demo";
  }>;
};

type InstagramInsightPost = {
  id: string;
  caption: string;
  mediaType: string;
  timestamp: string | null;
  permalink: string | null;
  likes: number | null;
  commentsCount: number | null;
  insights: Record<string, number | null>;
};

type CompetitorPost = {
  platform: string;
  url: string;
  format: string;
  metrics: {
    views?: number;
    likes?: number;
  };
};

type CompetitorAnalysis = {
  summary?: string;
  content?: {
    patterns?: string[];
  };
  actionPlan?: {
    doDifferently?: string[];
  };
  opportunities?: Array<{
    title?: string;
    evidence?: string;
    action?: string;
  }>;
};

type CompetitorSnapshot = {
  observedAt: string;
  observations: { posts: CompetitorPost[] };
  analysisJson: CompetitorAnalysis | null;
};

type CompetitorProfile = {
  id: string;
  name: string;
  snapshots: CompetitorSnapshot[];
};

type FormatPerformance = {
  format: string;
  posts: number;
  viewsTotal: number;
  viewsCount: number;
  likesTotal: number;
  likesCount: number;
};

function specificInsight(value: string | undefined) {
  const text = value?.trim();
  if (!text || text.length < 20) return null;
  if (/\b(saved sample|insufficient evidence|not enough evidence|unavailable|no data)\b/i.test(text)) {
    return null;
  }
  return text;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const periodOptions = [7, 30, 90] as const;
type Period = (typeof periodOptions)[number];

function instagramFormatLabel(mediaType: string) {
  switch (mediaType.toLocaleUpperCase()) {
    case "IMAGE":
      return "Photo";
    case "VIDEO":
      return "Video";
    case "CAROUSEL_ALBUM":
      return "Carousel";
    default:
      return mediaType.toLocaleLowerCase().replaceAll("_", " ");
  }
}

function average(total: number, count: number) {
  return count ? Math.round(total / count).toLocaleString() : "Unavailable";
}

function formatDay(date: Date, options?: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat("en", {
    timeZone: "UTC",
    ...options,
  }).format(date);
}

function ActivityChart({
  values,
  period,
  startDate,
}: {
  values: number[];
  period: Period;
  startDate: number;
}) {
  const width = 760;
  const height = 250;
  const left = 42;
  const right = 744;
  const top = 18;
  const bottom = 194;

  const peak = Math.max(1, ...values);
  const tickStep = Math.max(1, Math.ceil(peak / 3));
  const chartMaximum = tickStep * 3;

  const points = values.map((value, index) => {
    const x =
      left +
      (values.length < 2
        ? 0
        : (index / (values.length - 1)) * (right - left));

    const y = bottom - (value / chartMaximum) * (bottom - top);

    return { x, y, value };
  });

  const line = points.map(({ x, y }) => `${x},${y}`).join(" ");
  const area = `${left},${bottom} ${line} ${right},${bottom}`;

  const labelIndexes = [
    ...new Set([
      0,
      Math.round((values.length - 1) / 4),
      Math.round((values.length - 1) / 2),
      Math.round(((values.length - 1) * 3) / 4),
      values.length - 1,
    ]),
  ];

  const axisLabels =
    period === 7
      ? ({ weekday: "short" } as const)
      : ({ month: "short", day: "numeric" } as const);

  return (
    <div className="analytics-chart-wrap">
      <svg
        className="analytics-activity-chart"
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-labelledby="analytics-chart-title analytics-chart-description"
      >
        <title id="analytics-chart-title">
          Confirmed publishing activity over the last {period} days
        </title>

        <desc id="analytics-chart-description">
          Daily counts of live posts confirmed as published. Engagement and
          demo activity are excluded.
        </desc>

        {[0, 1, 2, 3].map((step) => {
          const value = tickStep * step;
          const y = bottom - (value / chartMaximum) * (bottom - top);

          return (
            <g key={step}>
              <line
                x1={left}
                x2={right}
                y1={y}
                y2={y}
                className="analytics-chart-gridline"
              />

              <text
                x={left - 10}
                y={y + 4}
                className="analytics-chart-axis-label"
                textAnchor="end"
              >
                {value}
              </text>
            </g>
          );
        })}

        <polygon points={area} className="analytics-chart-area" />
        <polyline points={line} className="analytics-chart-line" />

        {points.map(({ x, y, value }, index) => (
          <circle
            key={index}
            cx={x}
            cy={y}
            r={period === 7 ? 4 : 2.5}
            className="analytics-chart-point"
          >
            <title>
              {formatDay(
                new Date(startDate + index * DAY_MS),
                axisLabels
              )}
              : {value} published
            </title>
          </circle>
        ))}

        {labelIndexes.map((index) => (
          <text
            key={index}
            x={points[index]?.x ?? left}
            y={bottom + 25}
            className="analytics-chart-axis-label"
            textAnchor={
              index === 0
                ? "start"
                : index === values.length - 1
                  ? "end"
                  : "middle"
            }
          >
            {formatDay(
              new Date(startDate + index * DAY_MS),
              axisLabels
            )}
          </text>
        ))}
      </svg>
    </div>
  );
}

export function AnalyticsClient() {
  const [posts, setPosts] = useState<AnalyticsPost[]>([]);
  const [period, setPeriod] = useState<Period>(7);
  const [now, setNow] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const [instagramPosts, setInstagramPosts] =
    useState<InstagramInsightPost[] | null>(null);

  const [instagramError, setInstagramError] = useState("");
  const [instagramLoading, setInstagramLoading] = useState(true);
  const [competitors, setCompetitors] = useState<CompetitorProfile[] | null>(null);
  const [competitorError, setCompetitorError] = useState("");
  const [competitorLoading, setCompetitorLoading] = useState(true);

  const loadAnalytics = useCallback(async () => {
    setLoading(true);

    try {
      const loaded: AnalyticsPost[] = [];
      let offset = 0;

      while (true) {
        const response = await apiRequest<{
          posts: AnalyticsPost[];
        }>(`/api/posts?brandId=all&limit=500&offset=${offset}`);

        loaded.push(...response.posts);

        if (response.posts.length < 500) break;

        offset += response.posts.length;
      }

      setPosts(loaded);
      setError("");
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Could not load publishing activity."
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setNow(Date.now());
      void loadAnalytics();
    }, 0);

    return () => window.clearTimeout(timer);
  }, [loadAnalytics]);

  useEffect(() => {
    let active = true;

    apiRequest<{ posts: InstagramInsightPost[] }>("/api/listening")
      .then((response) => {
        if (active) {
          setInstagramPosts(response.posts);
          setInstagramError("");
        }
      })
      .catch((requestError: unknown) => {
        if (active) {
          setInstagramError(
            requestError instanceof Error
              ? requestError.message
              : "Instagram insights are unavailable."
          );
        }
      })
      .finally(() => {
        if (active) setInstagramLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;

    apiRequest<{ competitors: CompetitorProfile[] }>("/api/competitors")
      .then((response) => {
        if (active) {
          setCompetitors(response.competitors);
          setCompetitorError("");
        }
      })
      .catch((requestError: unknown) => {
        if (active) {
          setCompetitorError(
            requestError instanceof Error
              ? requestError.message
              : "Competitor research is unavailable."
          );
        }
      })
      .finally(() => {
        if (active) setCompetitorLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const refreshAnalytics = () => void loadAnalytics();

    window.addEventListener(postsUpdatedEvent, refreshAnalytics);

    return () =>
      window.removeEventListener(postsUpdatedEvent, refreshAnalytics);
  }, [loadAnalytics]);

  const summary = useMemo(() => {
    const currentDate = new Date(now ?? 0);

    const todayUtc = Date.UTC(
      currentDate.getUTCFullYear(),
      currentDate.getUTCMonth(),
      currentDate.getUTCDate()
    );

    const firstDay = todayUtc - (period - 1) * DAY_MS;

    const liveTargets = posts.flatMap((post) =>
      post.targets
        .filter((target) => target.publishingMode === "live")
        .map((target) => ({ post, target }))
    );

    const publishedInPeriod = liveTargets.filter(({ target }) => {
      if (
        !["PUBLISHED", "DELETED_ON_PLATFORM"].includes(target.status) ||
        !target.publishedAt
      ) {
        return false;
      }

      const timestamp = Date.parse(target.publishedAt);

      return (
        Number.isFinite(timestamp) &&
        timestamp >= firstDay &&
        timestamp < todayUtc + DAY_MS
      );
    });

    const dailyPublished = Array.from(
      { length: period },
      (_, day) => {
        const dateKey = new Date(
          firstDay + day * DAY_MS
        ).toISOString().slice(0, 10);

        return new Set(
          publishedInPeriod
            .filter(
              ({ target }) =>
                target.publishedAt &&
                new Date(target.publishedAt)
                  .toISOString()
                  .slice(0, 10) === dateKey
            )
            .map(({ post }) => post.id)
        ).size;
      }
    );

    const platformCounts = new Map<string, number>();

    for (const { target } of publishedInPeriod) {
      platformCounts.set(
        target.platform,
        (platformCounts.get(target.platform) ?? 0) + 1
      );
    }

    const statusCounts = {
      scheduled: liveTargets.filter(
        ({ target }) =>
          target.status === "PENDING" || target.status === "QUEUED"
      ).length,

      failed: liveTargets.filter(
        ({ target }) => target.status === "FAILED"
      ).length,
    };

    const recent = posts
      .map((post) => ({
        post,
        targets: post.targets.filter(
          (target) =>
            ["PUBLISHED", "DELETED_ON_PLATFORM"].includes(target.status) &&
            target.publishingMode === "live"
        ),
      }))
      .filter(({ targets }) => targets.length > 0)
      .sort((a, b) => {
        const latestPublished = (targets: typeof a.targets) =>
          Math.max(
            ...targets.map(
              (target) => Date.parse(target.publishedAt ?? "") || 0
            )
          );

        return (
          latestPublished(b.targets) - latestPublished(a.targets)
        );
      })
      .slice(0, 5);

    const publishedWithoutTimestamp = liveTargets.filter(
      ({ target }) =>
        target.status === "PUBLISHED" && !target.publishedAt
    ).length;

    return {
      published: new Set(
        publishedInPeriod.map(({ post }) => post.id)
      ).size,

      scheduled: statusCounts.scheduled,
      failed: statusCounts.failed,
      dailyPublished,
      chartStartDate: firstDay,

      byPlatform: [...platformCounts.entries()].sort(
        ([, a], [, b]) => b - a
      ),

      recent,
      publishedWithoutTimestamp,
    };
  }, [now, period, posts]);

  const instagramSummary = useMemo(() => {
    const postsWithInteractions = (instagramPosts ?? []).map(
      (post) => ({
        post,
        interactions:
          post.insights.total_interactions ??
          ((post.likes ?? 0) +
            (post.commentsCount ?? 0) +
            (post.insights.shares ?? 0) +
            (post.insights.saved ?? 0)),
      })
    );

    const availableSum = (key: string) => {
      const values = (instagramPosts ?? [])
        .map((post) => post.insights[key])
        .filter((value): value is number => typeof value === "number");

      return values.length
        ? values.reduce((sum, value) => sum + value, 0)
        : null;
    };

    const bestPost =
      [...postsWithInteractions]
        .filter(({ interactions }) => interactions > 0)
        .sort((a, b) => b.interactions - a.interactions)[0]?.post ??
      null;

    return {
      views: availableSum("views"),

      interactions: postsWithInteractions.some(
        ({ post }) =>
          typeof post.insights.total_interactions === "number" ||
          post.likes !== null ||
          post.commentsCount !== null ||
          typeof post.insights.shares === "number" ||
          typeof post.insights.saved === "number"
      )
        ? postsWithInteractions.reduce(
            (sum, item) => sum + item.interactions,
            0
          )
        : null,

      likes: (instagramPosts ?? []).some(
        (post) => post.likes !== null
      )
        ? (instagramPosts ?? []).reduce(
            (sum, post) => sum + (post.likes ?? 0),
            0
          )
        : null,

      comments: (instagramPosts ?? []).some(
        (post) => post.commentsCount !== null
      )
        ? (instagramPosts ?? []).reduce(
            (sum, post) => sum + (post.commentsCount ?? 0),
            0
          )
        : null,

      bestPost,
    };
  }, [instagramPosts]);

  const instagramFormats = useMemo(() => {
    const groups = new Map<string, FormatPerformance>();

    for (const post of instagramPosts ?? []) {
      const format = instagramFormatLabel(post.mediaType);
      const current = groups.get(format) ?? {
        format,
        posts: 0,
        viewsTotal: 0,
        viewsCount: 0,
        likesTotal: 0,
        likesCount: 0,
      };
      current.posts += 1;
      const views = post.insights.views;
      if (typeof views === "number") {
        current.viewsTotal += views;
        current.viewsCount += 1;
      }
      if (typeof post.likes === "number") {
        current.likesTotal += post.likes;
        current.likesCount += 1;
      }
      groups.set(format, current);
    }

    return [...groups.values()].sort(
      (left, right) =>
        (right.viewsCount ? right.viewsTotal / right.viewsCount : -1) -
          (left.viewsCount ? left.viewsTotal / left.viewsCount : -1) ||
        (right.likesCount ? right.likesTotal / right.likesCount : -1) -
          (left.likesCount ? left.likesTotal / left.likesCount : -1)
    );
  }, [instagramPosts]);

  const competitorEvidence = useMemo(() => {
    const analyses = (competitors ?? [])
      .flatMap((competitor) =>
        competitor.snapshots
          .filter((snapshot) => snapshot.analysisJson)
          .map((snapshot) => ({ competitor, snapshot }))
      )
      .sort(
        (left, right) =>
          Date.parse(right.snapshot.observedAt) -
          Date.parse(left.snapshot.observedAt)
      );

    const uniquePosts = new Map<string, { competitorId: string; competitorName: string; post: CompetitorPost }>();
    for (const competitor of competitors ?? []) {
      const snapshots = [...competitor.snapshots].sort((left, right) =>
        left.observedAt.localeCompare(right.observedAt)
      );
      for (const snapshot of snapshots) {
        for (const post of snapshot.observations.posts) {
          uniquePosts.set(`${post.platform}:${post.url}`, { competitorId: competitor.id, competitorName: competitor.name, post });
        }
      }
    }

    const groups = new Map<string, FormatPerformance>();
    for (const { post } of uniquePosts.values()) {
      const format = `${post.platform} · ${post.format.trim() || "Unspecified format"}`;
      const current = groups.get(format) ?? {
        format,
        posts: 0,
        viewsTotal: 0,
        viewsCount: 0,
        likesTotal: 0,
        likesCount: 0,
      };
      current.posts += 1;
      if (typeof post.metrics.views === "number") {
        current.viewsTotal += post.metrics.views;
        current.viewsCount += 1;
      }
      if (typeof post.metrics.likes === "number") {
        current.likesTotal += post.metrics.likes;
        current.likesCount += 1;
      }
      groups.set(format, current);
    }

    const latestAnalysis = analyses
      .map(({ competitor, snapshot }) => {
        const analysis = snapshot.analysisJson;
        const pattern = analysis?.content?.patterns
          ?.map(specificInsight)
          .find((value): value is string => value !== null);
        const gap = analysis?.actionPlan?.doDifferently
          ?.map(specificInsight)
          .find((value): value is string => value !== null);
        const opportunity = analysis?.opportunities?.find((item) =>
          specificInsight(item.evidence) !== null
        );
        const supportingPost = [...uniquePosts.values()].find(({ competitorId, post }) =>
          competitorId === competitor.id &&
          (typeof post.metrics.views === "number" || typeof post.metrics.likes === "number") &&
          /^https?:\/\//i.test(post.url)
        );
        return {
          competitor,
          pattern,
          gap,
          sourcePost: supportingPost?.post ?? null,
          opportunity: opportunity
            ? {
                title: specificInsight(opportunity.title),
                evidence: specificInsight(opportunity.evidence),
                action: specificInsight(opportunity.action),
              }
            : null,
        };
      })
      .find((item) => item.sourcePost && (item.pattern || item.gap || item.opportunity));

    const topPosts = [...uniquePosts.values()]
      .filter(({ post }) =>
        typeof post.metrics.views === "number" || typeof post.metrics.likes === "number"
      )
      .sort((left, right) =>
        (right.post.metrics.views ?? -1) - (left.post.metrics.views ?? -1) ||
        (right.post.metrics.likes ?? -1) - (left.post.metrics.likes ?? -1)
      )
      .slice(0, 4);

    return {
      latestAnalysis: latestAnalysis ?? null,
      formats: [...groups.values()]
        .filter((item) => item.viewsCount > 0 || item.likesCount > 0)
        .sort(
          (left, right) =>
            (right.viewsCount ? right.viewsTotal / right.viewsCount : -1) -
              (left.viewsCount ? left.viewsTotal / left.viewsCount : -1) ||
            (right.likesCount ? right.likesTotal / right.likesCount : -1) -
              (left.likesCount ? left.likesTotal / left.likesCount : -1)
        )
        .slice(0, 3),
      profileCount: (competitors ?? []).length,
      postCount: uniquePosts.size,
      topPosts,
    };
  }, [competitors]);

  const maxPlatformCount = Math.max(
    1,
    ...summary.byPlatform.map(([, count]) => count)
  );

  return (
    <section className="dashboard-content analytics-page analytics-redesign">

      {/* HEADER */}
      <header className="analytics-page-heading">
        <div>
          <h1>Analytics</h1>
          <p className="dashboard-lead">
            Publishing activity, Instagram post performance, and competitor evidence.
          </p>
        </div>

        <div className="analytics-header-actions">
          <div
            className="analytics-period-switch"
            role="group"
            aria-label="Publishing activity period"
          >
            {periodOptions.map((days) => (
              <button
                key={days}
                type="button"
                className={period === days ? "is-active" : ""}
                aria-pressed={period === days}
                onClick={() => setPeriod(days)}
              >
                {days} days
              </button>
            ))}
          </div>
        </div>
      </header>

      {/* ERROR AND LOADING */}
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : loading ? (
        <p className="loading-label" role="status">
          Loading analytics…
        </p>
      ) : (
        <>
          {/* SUMMARY CARDS */}
          <section
            className="analytics-metric-grid"
            aria-label="Publishing summary"
          >
            <article className="analytics-metric">
              <span>Published posts</span>
              <strong>{summary.published.toLocaleString()}</strong>
              <small>Unique, confirmed posts</small>
            </article>

            <article className="analytics-metric">
              <span>Scheduled targets</span>
              <strong>{summary.scheduled.toLocaleString()}</strong>
              <small>Current live queue</small>
            </article>

            <article className="analytics-metric">
              <span>Failed targets</span>
              <strong>{summary.failed.toLocaleString()}</strong>
              <small>Current live targets</small>
            </article>
          </section>

          {/* PUBLISHING ACTIVITY AND PLATFORM PERFORMANCE */}
          <div className="analytics-main-grid">

            <section
              className="analytics-panel analytics-activity-panel"
              aria-labelledby="analytics-activity-title"
            >
              <div className="analytics-section-heading">
                <div>
                  <h2 id="analytics-activity-title">
                    Publishing activity
                  </h2>

                  <p className="analytics-chart-caption">
                    Confirmed live posts per day
                  </p>
                </div>

                <span className="analytics-period-label">
                  Last {period} days
                </span>
              </div>

              {summary.published ? (
                <ActivityChart
                  values={summary.dailyPublished}
                  period={period}
                  startDate={summary.chartStartDate}
                />
              ) : (
                <div className="analytics-activity-empty">
                  <strong>No live posts in this period</strong>

                  <p>
                    Publishing activity will appear after a platform
                    confirms a post.
                  </p>

                  <Link href="/dashboard/create">
                    Create a post
                  </Link>
                </div>
              )}

              {summary.publishedWithoutTimestamp > 0 && (
                <p className="analytics-data-note">
                  Across all records,{" "}
                  {summary.publishedWithoutTimestamp.toLocaleString()}{" "}
                  published{" "}
                  {summary.publishedWithoutTimestamp === 1
                    ? "target has"
                    : "targets have"}{" "}
                  no timestamp and cannot be plotted.
                </p>
              )}
            </section>

            <section
              className="analytics-panel analytics-channel-panel"
              aria-labelledby="analytics-platform-title"
            >
              <div className="analytics-section-heading">
                <div>
                  <h2 id="analytics-platform-title">
                    Published by platform
                  </h2>

                  <p className="analytics-chart-caption">
                    Live targets · last {period} days
                  </p>
                </div>
              </div>

              {summary.byPlatform.length ? (
                <div className="analytics-platform-chart">
                  {summary.byPlatform.map(([platform, count]) => (
                    <div
                      className="analytics-platform-row"
                      key={platform}
                    >
                      <div>
                        <strong>{platform}</strong>
                        <span>{count.toLocaleString()}</span>
                      </div>

                      <div
                        className="analytics-platform-track"
                        role="img"
                        aria-label={`${count} published targets on ${platform}`}
                      >
                        <span
                          style={{
                            width: `${(count / maxPlatformCount) * 100}%`,
                          }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="analytics-empty-chart">
                  No confirmed publishing in this period.
                </p>
              )}

              <Link href="/dashboard/posts">
                View published posts
              </Link>
            </section>

          </div>

          {/* INSTAGRAM INSIGHTS AND RECENT POSTS */}
          <div className="analytics-main-grid">

            <section
              className="analytics-panel analytics-instagram-panel"
              aria-labelledby="analytics-instagram-title"
            >
              <div className="analytics-section-heading">
                <div>
                  <h2 id="analytics-instagram-title">
                    Instagram insights
                  </h2>

                  <p className="analytics-chart-caption">
                    Recent media, separate from the selected publishing period
                  </p>
                </div>
              </div>

              <div
                className="analytics-instagram-detail"
                aria-live="polite"
              >
                {instagramError ? (
                  <p role="status">
                    Instagram insights unavailable: {instagramError}
                  </p>
                ) : instagramLoading ? (
                  <p role="status">
                    Loading Instagram insights…
                  </p>
                ) : !instagramPosts?.length ? (
                  <p>
                    No recent Instagram media with insights is available.
                  </p>
                ) : (
                  <>
                    <div>
                      <span>Views</span>
                      <strong>
                        {instagramSummary.views === null
                          ? "Unavailable"
                          : instagramSummary.views.toLocaleString()}
                      </strong>
                    </div>

                    <div>
                      <span>Likes</span>
                      <strong>
                        {instagramSummary.likes === null
                          ? "Unavailable"
                          : instagramSummary.likes.toLocaleString()}
                      </strong>
                    </div>

                    <div>
                      <span>Comments</span>
                      <strong>
                        {instagramSummary.comments === null
                          ? "Unavailable"
                          : instagramSummary.comments.toLocaleString()}
                      </strong>
                    </div>

                    <div>
                      <span>Interactions</span>
                      <strong>
                        {instagramSummary.interactions === null
                          ? "Unavailable"
                          : instagramSummary.interactions.toLocaleString()}
                      </strong>
                    </div>

                    {instagramSummary.bestPost && (
                      <div className="analytics-best-post">
                        <span>
                          Most interactions on a recent post
                        </span>

                        {instagramSummary.bestPost.permalink ? (
                          <a
                            href={instagramSummary.bestPost.permalink}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {instagramSummary.bestPost.caption.trim().slice(0, 100) ||
                              instagramSummary.bestPost.mediaType}
                          </a>
                        ) : (
                          <strong>
                            {instagramSummary.bestPost.caption.trim().slice(0, 100) ||
                              instagramSummary.bestPost.mediaType}
                          </strong>
                        )}

                        <small>
                          {(
                            instagramSummary.bestPost.insights.total_interactions ??
                            ((instagramSummary.bestPost.likes ?? 0) +
                              (instagramSummary.bestPost.commentsCount ?? 0))
                          ).toLocaleString()}{" "}
                          interactions
                        </small>
                      </div>
                    )}
                  </>
                )}
              </div>
            </section>

            <section
              className="analytics-panel analytics-recent-panel"
              aria-labelledby="analytics-recent-title"
            >
              <div className="analytics-section-heading">
                <h2 id="analytics-recent-title">
                  Recently published
                </h2>

                <Link href="/dashboard/posts">
                  View all
                </Link>
              </div>

              {summary.recent.length ? (
                summary.recent.map(({ post, targets }) => {
                  const publishedAt =
                    targets
                      .map((target) => target.publishedAt)
                      .filter(
                        (value): value is string => Boolean(value)
                      )
                      .sort()
                      .at(-1) ?? null;

                  const targetLabels = targets
                    .map(
                      (target) =>
                        `${target.platform}${
                          target.status === "DELETED_ON_PLATFORM"
                            ? " · removed"
                            : ""
                        }`
                    )
                    .join(", ");

                  return (
                    <article key={post.id}>
                      <div>
                        <strong>
                          {post.title ?? "Untitled post"}
                        </strong>

                        <span>{targetLabels}</span>
                      </div>

                      {publishedAt ? (
                        <time dateTime={publishedAt}>
                          {formatDay(new Date(publishedAt), {
                            month: "short",
                            day: "numeric",
                            year: "numeric",
                          })}
                        </time>
                      ) : (
                        <span className="analytics-date-unavailable">
                          Date unavailable
                        </span>
                      )}
                    </article>
                  );
                })
              ) : (
                <p className="analytics-empty-chart">
                  No confirmed live posts yet.
                </p>
              )}
            </section>

          </div>

          <div className="analytics-evidence-grid">
            <section
              className="analytics-panel analytics-evidence-panel"
              aria-labelledby="analytics-format-title"
            >
              <div className="analytics-section-heading">
                <div>
                  <h2 id="analytics-format-title">Your post performance by format</h2>
                  <p className="analytics-chart-caption">
                    Recent Instagram media · averages use only posts with that metric
                  </p>
                </div>
              </div>
              {instagramError ? (
                <p className="analytics-evidence-state" role="alert">
                  Instagram format performance could not be loaded: {instagramError}
                </p>
              ) : instagramLoading ? (
                <p className="analytics-evidence-state" role="status">
                  Loading Instagram post performance…
                </p>
              ) : instagramFormats.length ? (
                <div className="analytics-format-list">
                  {instagramFormats.map((item) => (
                    <article className="analytics-format-row" key={item.format}>
                      <strong>{item.format}</strong>
                      <span>
                        {item.posts} {item.posts === 1 ? "post" : "posts"} · avg{" "}
                        {average(item.viewsTotal, item.viewsCount)} views ({item.viewsCount} measured) · avg{" "}
                        {average(item.likesTotal, item.likesCount)} likes ({item.likesCount} measured)
                      </span>
                    </article>
                  ))}
                </div>
              ) : (
                <p className="analytics-evidence-state">
                  No recent Instagram media with measurable views or likes is available for format analysis.
                </p>
              )}
            </section>

            <section
              className="analytics-panel analytics-evidence-panel"
              aria-labelledby="analytics-competitor-title"
            >
              <div className="analytics-section-heading">
                <div>
                  <h2 id="analytics-competitor-title">Competitor patterns</h2>
                  <p className="analytics-chart-caption">
                    Public post metrics and evidence-backed strategy
                  </p>
                </div>
              </div>
              {competitorError ? (
                <p className="analytics-evidence-state" role="alert">
                  Competitor research could not be loaded: {competitorError}
                </p>
              ) : competitorLoading ? (
                <p className="analytics-evidence-state" role="status">
                  Loading competitor evidence…
                </p>
              ) : !competitorEvidence.profileCount ? (
                <p className="analytics-evidence-state">
                  No competitor profiles are saved yet. Add profiles to compare public content and strategy.
                </p>
              ) : (
                <>
                  {competitorEvidence.latestAnalysis ? (
                    <article className="analytics-competitor-observation">
                      <strong>{competitorEvidence.latestAnalysis.competitor.name}</strong>
                      {competitorEvidence.latestAnalysis.sourcePost && (
                        <>
                          <p>
                            Source: {competitorEvidence.latestAnalysis.sourcePost.platform} ·{" "}
                            {competitorEvidence.latestAnalysis.sourcePost.format} ·{" "}
                            {typeof competitorEvidence.latestAnalysis.sourcePost.metrics.views === "number"
                              ? `${competitorEvidence.latestAnalysis.sourcePost.metrics.views.toLocaleString()} views`
                              : `${competitorEvidence.latestAnalysis.sourcePost.metrics.likes?.toLocaleString() ?? "Measured"} likes`}
                          </p>
                          <a href={competitorEvidence.latestAnalysis.sourcePost.url} target="_blank" rel="noreferrer">
                            View supporting post
                          </a>
                        </>
                      )}
                    {competitorEvidence.latestAnalysis.pattern && (
                        <p>
                          Observed pattern:{" "}
                        {competitorEvidence.latestAnalysis.pattern}
                        </p>
                      )}
                    {competitorEvidence.latestAnalysis.gap && (
                        <p>
                          Possible gap to test:{" "}
                        {competitorEvidence.latestAnalysis.gap}
                        </p>
                      )}
                    {competitorEvidence.latestAnalysis.opportunity?.evidence && (
                      <p>
                        Evidence: {competitorEvidence.latestAnalysis.opportunity.evidence}
                        {competitorEvidence.latestAnalysis.opportunity.action
                          ? ` Next test: ${competitorEvidence.latestAnalysis.opportunity.action}`
                          : ""}
                      </p>
                    )}
                    </article>
                  ) : (
                    <p className="analytics-evidence-state">
                      {competitorEvidence.postCount
                        ? "Public posts are saved, but no evidence-linked strategy finding is available yet."
                        : "Profiles are saved, but no public post evidence has been collected yet."}
                    </p>
                  )}
                  {competitorEvidence.formats.length > 0 && (
                    <div className="analytics-format-list" aria-label="Competitor post formats">
                      {competitorEvidence.formats.map((item) => (
                        <article className="analytics-format-row" key={item.format}>
                          <strong>{item.format}</strong>
                          <span>
                            {item.posts} {item.posts === 1 ? "post" : "posts"} · avg{" "}
                            {average(item.viewsTotal, item.viewsCount)} views ({item.viewsCount} measured) · avg{" "}
                            {average(item.likesTotal, item.likesCount)} likes ({item.likesCount} measured)
                          </span>
                        </article>
                      ))}
                    </div>
                  )}
                  {competitorEvidence.topPosts.length > 0 && (
                    <div className="analytics-competitor-posts" aria-label="Top measured competitor posts">
                      <strong className="analytics-competitor-posts-title">Top measured posts</strong>
                      {competitorEvidence.topPosts.map(({ competitorName, post }) => (
                        <article key={`${post.platform}:${post.url}`}>
                          <div>
                            <strong>{competitorName}</strong>
                            <span>{post.platform} · {post.format}</span>
                          </div>
                          <p>
                            {typeof post.metrics.views === "number"
                              ? `${post.metrics.views.toLocaleString()} views`
                              : "Views unavailable"}
                            {" · "}
                            {typeof post.metrics.likes === "number"
                              ? `${post.metrics.likes.toLocaleString()} likes`
                              : "Likes unavailable"}
                          </p>
                          {/^https?:\/\//i.test(post.url) && (
                            <a href={post.url} target="_blank" rel="noreferrer">
                              View source
                            </a>
                          )}
                        </article>
                      ))}
                    </div>
                  )}
                  <p className="analytics-evidence-note">
                    Averages use captured public posts only. These samples indicate correlation, not causation.
                  </p>
                </>
              )}
              <Link href="/dashboard/competitors">Open competitor intelligence</Link>
            </section>
          </div>
        </>
      )}
    </section>
  );
}
