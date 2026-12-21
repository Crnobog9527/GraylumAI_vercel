import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs";
import { PHASE_DEVELOPMENT_SERVER, PHASE_PRODUCTION_BUILD } from "next/constants";
import { validateRedisEnvForBuild } from "../../packages/api/src/lib/envValidator";
import { buildRobotsHeaderRules, SITE_INDEXING_ENV } from "./src/lib/robots-policy";
import { buildLegacyHostRedirects, buildPathRedirects, SINGLE_HOST_REDIRECTS_ENV } from "./src/lib/single-host-redirects";

const sentryBuildUploadEnabled =
  process.env.ENABLE_SENTRY_BUILD_UPLOAD === "true" &&
  Boolean(
    process.env.SENTRY_AUTH_TOKEN &&
    process.env.SENTRY_ORG &&
    process.env.SENTRY_PROJECT
  );

// Observe resource violations before enforcing CSP. Checkout/portal navigation is
// a top-level redirect, not an embedded resource. MiSans is served from /fonts.
const reportOnlyCsp = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  // VOICE-2 PR-7 (Owner 2026-11-14 in the controller window: "同意放开"): Google's file picker (apis.google.com) and its sign-in
  // token client (accounts.google.com), named hosts only, no wildcard.
  "script-src 'self' 'unsafe-inline' https://www.googletagmanager.com https://apis.google.com https://accounts.google.com https://a7s.ai",
  // VOICE-2 PR-7: the picker and the Google sign-in window are frames from these two hosts; same-origin frames stay as before.
  "frame-src 'self' https://docs.google.com https://accounts.google.com",
  "style-src 'self' 'unsafe-inline'",
  [
    // STORAGE-R2: user files (ticket attachments, library previews) are presigned URLs on R2's S3 host.
    "img-src 'self' data: blob: https://*.supabase.co https://*.r2.cloudflarestorage.com",
    "https://*.google-analytics.com https://www.googletagmanager.com",
  ].join(" "),
  "font-src 'self'",
  "media-src 'self' blob: https://*.supabase.co https://*.r2.cloudflarestorage.com",
  [
    "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://*.r2.cloudflarestorage.com",
    "https://*.ingest.sentry.io https://*.ingest.us.sentry.io https://*.ingest.de.sentry.io",
    "https://vitals.vercel-insights.com",
    // ANALYTICS: GA4 collection (report-only, observed before enforcing). Termly's consent script is gone (ANALYTICS-CONSENT).
    "https://*.google-analytics.com https://*.analytics.google.com https://www.googletagmanager.com",
    // ANALYTICS-A7S: A7s's collection address (the tracker script also comes from a7s.ai, allowed in script-src).
    "https://a7s.ai",
    // VOICE-2 PR-7: the picked files are downloaded in the browser from the Drive API.
    "https://www.googleapis.com https://content.googleapis.com",
  ].join(" "),
  // Session Replay uses a compression worker.
  "worker-src 'self' blob:",
].join("; ");

const nextConfig: NextConfig = {
  devIndicators: false,
  // VERCEL-COST-2: a Vercel build does not type-check again. Every commit that reaches staging or main has passed the required
  // "Lint & Type Check" / "TypeScript Check" (pnpm --filter web typecheck: next typegen && tsc --noEmit, the same tsconfig, tests
  // included). Local and CI builds (Build Check) still check types.
  typescript: { ignoreBuildErrors: process.env.VERCEL === "1" },
  // The browser's saved page data (lib/persisted-cache.ts) is dropped whenever the build changes: new code never reads old data's shape.
  env: { NEXT_PUBLIC_CACHE_BUILD: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 12) ?? "dev" },
  // One root layout per language (app/(zh-hans), app/zh-tw): an address that matches no route is answered by
  // app/global-not-found.tsx, since no single layout covers it.
  experimental: { globalNotFound: true },
  // Single host (E1): old addresses and, once switched on, the old hosts. The rules and why are in
  // src/lib/single-host-redirects; the host rules come first so an old host goes to www in one step.
  async redirects() {
    return [
      ...buildLegacyHostRedirects(process.env[SINGLE_HOST_REDIRECTS_ENV]),
      ...buildPathRedirects(),
    ];
  },
  async headers() {
    return [{
      source: "/:path*",
      headers: [
        { key: "X-Content-Type-Options", value: "nosniff" },
        // ANALYTICS plan §3.3: only the origin, even within the site, so no path or query reaches a referrer.
        { key: "Referrer-Policy", value: "strict-origin" },
        { key: "X-Frame-Options", value: "DENY" },
        {
          key: "Permissions-Policy",
          value: "camera=(), microphone=(), geolocation=(), accelerometer=(), gyroscope=(), magnetometer=(), usb=(), serial=(), hid=()",
        },
        // Start with 30 days on this host only; preload is difficult to undo.
        { key: "Strict-Transport-Security", value: "max-age=2592000" },
        { key: "Content-Security-Policy-Report-Only", value: reportOnlyCsp },
      ],
    },
    // X-Robots-Tag: every response stays noindex unless SITE_INDEXING is exactly "public"; on the public
    // environment only logged-in, login and status pages keep it (SEO_GEO_SPEC sections 2 and 15). Read at
    // build time; staging and production build in separate Vercel projects with their own value.
    ...buildRobotsHeaderRules(process.env[SITE_INDEXING_ENV]),
    {
      // Only content-addressed font resources are immutable, not the notices.
      source: "/fonts/misans/:asset(.+\\.(?:woff2|css))",
      headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
    }];
  },
  transpilePackages: [
    "@repo/api",
    "@radix-ui/react-avatar",
    "@radix-ui/react-dialog",
    "@radix-ui/react-select",
    "@radix-ui/react-dropdown-menu",
    "@radix-ui/react-label",
    "@radix-ui/react-slot",
  ],
};

// Sentry configuration options
const sentryWebpackPluginOptions = {
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
  authToken: process.env.SENTRY_AUTH_TOKEN,

  silent: !process.env.CI,
  telemetry: false,
  widenClientFileUpload: sentryBuildUploadEnabled,
  sourcemaps: {
    disable: !sentryBuildUploadEnabled,
  },
  release: {
    create: sentryBuildUploadEnabled,
    finalize: sentryBuildUploadEnabled,
  },
  tunnelRoute: "/monitoring",
};

export default withSentryConfig((phase: string) => {
  if (phase === PHASE_PRODUCTION_BUILD) validateRedisEnvForBuild();
  // All three Sentry initializers use debug: false. Fold out the SDK's internal debug logging in release builds.
  if (phase === PHASE_PRODUCTION_BUILD) return { ...nextConfig, compiler: { define: { __SENTRY_DEBUG__: false } } };
  // Disposable sim servers never reuse compiler state across runs. Webpack evicts idle entries
  // and serializes its disk cache on the event loop (#1794). Keep its warmed entries in memory.
  // Turbopack tracks route dependencies and invalidations itself. It ignores onDemandEntries
  // and webpack.cache, and enables a separate persistent development cache by default.
  if (phase === PHASE_DEVELOPMENT_SERVER && process.env.SIM_KEEP_COMPILED === "1") return {
    ...nextConfig,
    experimental: { ...nextConfig.experimental, turbopackFileSystemCacheForDev: false },
    onDemandEntries: { maxInactiveAge: 6 * 60 * 60 * 1000, pagesBufferLength: 200 },
    webpack: (config: { cache?: unknown }, { dev }: { dev: boolean }) => {
      if (dev) config.cache = false;
      return config;
    },
  };
  return nextConfig;
}, sentryWebpackPluginOptions);
