export type CompetitorFormatSummary = {
  platform: string;
  format: string;
  samplePosts: number;
  views: number | null;
  viewsSamplePosts: number;
  likes: number | null;
  likesSamplePosts: number;
};

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function metric(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : null;
}

export function summarizeCompetitorPostPerformance(observations: unknown): CompetitorFormatSummary[] {
  const posts = record(observations).posts;
  if (!Array.isArray(posts)) return [];

  const unique = new Map<string, Record<string, unknown>>();
  for (const [index, value] of posts.entries()) {
    const post = record(value);
    const platform = typeof post.platform === "string" ? post.platform.trim() : "";
    const url = typeof post.url === "string" ? post.url.trim() : "";
    const format = typeof post.format === "string" ? post.format.trim() : "";
    if (!platform || !format) continue;
    const identity = url || (typeof post.id === "string" ? post.id : null) ||
      (typeof post.externalId === "string" ? post.externalId : null) ||
      `${format.toLowerCase()}:${String(post.publishedAt ?? "")}:${index}`;
    const key = `${platform.toLowerCase()}:${identity}`;
    unique.set(key, post);
  }

  const groups = new Map<string, {
    platform: string;
    format: string;
    samplePosts: number;
    viewsTotal: number;
    viewsSamplePosts: number;
    likesTotal: number;
    likesSamplePosts: number;
  }>();
  for (const post of unique.values()) {
    const platform = (post.platform as string).trim();
    const format = (post.format as string).trim();
    const key = `${platform.toLowerCase()}:${format.toLowerCase()}`;
    const group = groups.get(key) ?? {
      platform,
      format,
      samplePosts: 0,
      viewsTotal: 0,
      viewsSamplePosts: 0,
      likesTotal: 0,
      likesSamplePosts: 0,
    };
    const metrics = record(post.metrics);
    const views = metric(metrics.views);
    const likes = metric(metrics.likes);
    group.samplePosts += 1;
    if (views !== null) {
      group.viewsTotal += views;
      group.viewsSamplePosts += 1;
    }
    if (likes !== null) {
      group.likesTotal += likes;
      group.likesSamplePosts += 1;
    }
    groups.set(key, group);
  }

  return [...groups.values()]
    .map((group) => ({
      platform: group.platform,
      format: group.format,
      samplePosts: group.samplePosts,
      views: group.viewsSamplePosts ? Math.round(group.viewsTotal / group.viewsSamplePosts) : null,
      viewsSamplePosts: group.viewsSamplePosts,
      likes: group.likesSamplePosts ? Math.round(group.likesTotal / group.likesSamplePosts) : null,
      likesSamplePosts: group.likesSamplePosts,
    }))
    .sort((left, right) =>
      (right.views ?? -1) - (left.views ?? -1) ||
      (right.likes ?? -1) - (left.likes ?? -1) ||
      right.samplePosts - left.samplePosts
    )
    .slice(0, 8);
}
