import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER } from "next/constants";

const common: NextConfig = {
  // The shared package is TypeScript source.
  transpilePackages: ["@planform/shared"],
  turbopack: {
    rules: {
      "*.css": { loaders: ["@tailwindcss/turbopack"], as: "*.css" },
    },
  },
};

/** In development, `/api` is forwarded to the Worker, so that the browser only ever talks to one origin. */
const development: NextConfig = {
  ...common,
  // The development badge covers the status bar. Errors are still shown.
  devIndicators: false,
  experimental: {
    // Also applies to rewrites (as of 16.5), where a longer body is cut off and the upload never finishes.
    // Must stay above MAX_UPLOAD_BYTES of the Worker, which enforces the real limit.
    proxyClientMaxBodySize: "64mb",
    // In milliseconds. The default of 30 s would cut off an answer of the AI, for which the Worker waits up to 50 s.
    proxyTimeout: 60_000,
  },
  rewrites: async () => [{ source: "/api/:path*", destination: "http://localhost:8787/api/:path*" }],
};

/** The build is a folder of static files, `out`. The Worker serves them, with the headers in `public/_headers`. */
const production: NextConfig = { ...common, output: "export" };

const nextConfig = (phase: string) => (phase === PHASE_DEVELOPMENT_SERVER ? development : production);

export default nextConfig;
