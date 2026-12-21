import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  distDir: process.env.NEXT_TEST_MODE === "true" ? ".next-playwright" : ".next",
  images: { unoptimized: true },
  devIndicators: false,
  experimental: {
    agentUpgrade: "security",
  },
  transpilePackages: ["@united-technologies/shared"],
  cacheComponents: true,
  partialPrefetching: true,
  async headers() {
    const noStoreHeaders = [
      {
        key: "Cache-Control",
        value: "private, no-store, max-age=0, must-revalidate",
      },
    ];

    return [
      { source: "/login", headers: noStoreHeaders },
      { source: "/signup", headers: noStoreHeaders },
    ];
  },
  turbopack: {
    root: path.resolve(process.cwd(), "../.."),
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
