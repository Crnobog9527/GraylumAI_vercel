/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */

/**
 * Public analytics settings (ANALYTICS plan §3, §8). Every value comes from the environment and is inlined
 * at build time; when a value is missing or malformed that part stays off: no script is loaded and nothing
 * is sent, and pages work as before. None of these are secrets (they appear in the page source).
 * Termly's consent banner is gone (ANALYTICS-CONSENT); `NEXT_PUBLIC_TERMLY_WEBSITE_UUID` is no longer read.
 */
export type VercelAnalyticsCategory = 'essential' | 'analytics';

export type AnalyticsConfig = {
  /** GA4 measurement ID, `G-…`; staging and production use different properties. */
  gaMeasurementId: string | null;
  /** pvuv.ai site id (ANALYTICS-PVUV); gates the server sign-up event only (A7s replaced the pvuv script, ANALYTICS-A7S). */
  pvuvSite: string | null;
  /** Whether Speed Insights waits for statistics consent (plan O5). Default: analytics (it waits). Web Analytics never waits. */
  vercelCategory: VercelAnalyticsCategory;
};

const GA_MEASUREMENT_ID = /^G-[A-Z0-9]{4,16}$/;
const PVUV_SITE = /^[A-Za-z0-9_-]{4,64}$/;

export function parseAnalyticsConfig(env: Record<string, string | undefined>): AnalyticsConfig {
  const ga = env.NEXT_PUBLIC_GA4_MEASUREMENT_ID?.trim() ?? '';
  const pvuv = env.NEXT_PUBLIC_PVUV_SITE?.trim() ?? '';
  return {
    pvuvSite: PVUV_SITE.test(pvuv) ? pvuv : null,
    gaMeasurementId: GA_MEASUREMENT_ID.test(ga) ? ga : null,
    vercelCategory: env.NEXT_PUBLIC_VERCEL_ANALYTICS_CATEGORY?.trim() === 'essential' ? 'essential' : 'analytics',
  };
}

// A bundle built without Next.js (component tests) has no `process`: read as unset there.
const fromEnv = (read: () => string | undefined) => {
  try { return read(); } catch { return undefined; }
};

// Written out one by one so Next.js inlines each NEXT_PUBLIC_ value into the client bundle.
export const ANALYTICS_CONFIG: AnalyticsConfig = parseAnalyticsConfig({
  NEXT_PUBLIC_GA4_MEASUREMENT_ID: fromEnv(() => process.env.NEXT_PUBLIC_GA4_MEASUREMENT_ID),
  NEXT_PUBLIC_PVUV_SITE: fromEnv(() => process.env.NEXT_PUBLIC_PVUV_SITE),
  NEXT_PUBLIC_VERCEL_ANALYTICS_CATEGORY: fromEnv(() => process.env.NEXT_PUBLIC_VERCEL_ANALYTICS_CATEGORY),
});

export function gtagScriptUrl(measurementId: string): string {
  return `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(measurementId)}`;
}
