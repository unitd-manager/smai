import assert from "node:assert/strict";
import test from "node:test";
import { summarizeCompetitorPostPerformance } from "../src/services/competitor-post-performance.js";

test("competitor performance deduplicates captured posts and averages only measured metrics", () => {
  const summary = summarizeCompetitorPostPerformance({
    posts: [
      { platform: "Instagram", url: "https://example.com/1", format: "Reel", metrics: { views: 100, likes: 8 } },
      { platform: "Instagram", url: "https://example.com/1", format: "Reel", metrics: { views: 100, likes: 8 } },
      { platform: "Instagram", url: "https://example.com/2", format: "Reel", metrics: { views: 300 } },
      { platform: "Instagram", url: "https://example.com/3", format: "Carousel", metrics: { likes: 20 } },
    ],
  });

  assert.deepEqual(summary, [
    { platform: "Instagram", format: "Reel", samplePosts: 2, views: 200, viewsSamplePosts: 2, likes: 8, likesSamplePosts: 1 },
    { platform: "Instagram", format: "Carousel", samplePosts: 1, views: null, viewsSamplePosts: 0, likes: 20, likesSamplePosts: 1 },
  ]);
});

test("competitor performance ignores malformed posts and missing metric values", () => {
  assert.deepEqual(summarizeCompetitorPostPerformance({
    posts: [
      { platform: "Instagram", format: "Photo", metrics: { views: null, likes: -4 } },
      { platform: "", format: "Video", metrics: { views: 500 } },
      { platform: "Instagram", format: "", metrics: { views: 500 } },
      null,
    ],
  }), [
    { platform: "Instagram", format: "Photo", samplePosts: 1, views: null, viewsSamplePosts: 0, likes: null, likesSamplePosts: 0 },
  ]);
});
