import type { NextConfig } from "next";

/**
 * The browser only ever talks to this origin. `/api` is forwarded to the Worker, which keeps the
 * session cookie first-party and avoids cross-origin requests.
 */
const apiOrigin = process.env.API_ORIGIN ?? "http://localhost:8787";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "same-origin" },
  { key: "X-Frame-Options", value: "DENY" },
  {
    key: "Content-Security-Policy",
    value: "frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'",
  },
];

const nextConfig: NextConfig = {
  // The shared package is TypeScript source.
  transpilePackages: ["@planform/shared"],
  poweredByHeader: false,
  // The development badge covers the status bar. Errors are still shown.
  devIndicators: false,
  experimental: {
    // Also applies to rewrites (as of 16.5), where a longer body is cut off and the upload never finishes.
    // Must stay above MAX_UPLOAD_BYTES of the Worker, which enforces the real limit.
    proxyClientMaxBodySize: "64mb",
    // In milliseconds. The default of 30 s would cut off an answer of the AI, for which the Worker waits up to 50 s.
    proxyTimeout: 60_000,
  },
  rewrites: async () => [{ source: "/api/:path*", destination: `${apiOrigin}/api/:path*` }],
  headers: async () => [{ source: "/:path*", headers: securityHeaders }],
  turbopack: {
    rules: {
      "*.css": { loaders: ["@tailwindcss/turbopack"], as: "*.css" },
    },
  },
};

export default nextConfig;
