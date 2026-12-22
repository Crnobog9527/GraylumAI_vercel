// This file configures the initialization of Sentry on the server.
// The config you add here will be used whenever the server handles a request.
// https://docs.sentry.io/platforms/javascript/guides/nextjs/

import * as Sentry from "@sentry/nextjs";
import { SENTRY_PRIVACY_OPTIONS, scrubTraceHeaderIntegration } from "./src/lib/sentry-privacy";
import { scrubErrorEvent } from "./src/lib/sentry-scrub";
import { countServerError } from "./src/lib/sentry-error-spike";

function getSentryEnvironment() {
  return (
    process.env.SENTRY_ENVIRONMENT ??
    process.env.APP_ENV ??
    process.env.NEXT_PUBLIC_APP_ENV ??
    process.env.NODE_ENV
  );
}

Sentry.init({
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,

  // Environment identification
  environment: getSentryEnvironment(),

  // Sample 10% of production traces to reduce event volume and monitoring cost.
  tracesSampleRate: process.env.NODE_ENV === "production" ? 0.1 : 0,

  // Setting this option to true will print useful information to the console while you're setting up Sentry.
  debug: false,

  // Filter out noisy errors
  ignoreErrors: [
    // Network errors
    "ECONNREFUSED",
    "ECONNRESET",
    "ETIMEDOUT",
    "ENOTFOUND",

    // User cancellation
    "AbortError",
    "The operation was aborted",
    "signal is aborted without reason",

    // Expected errors
    "NEXT_NOT_FOUND",
    "NEXT_REDIRECT",
  ],

  // DATA-ERASURE E7: never send personal data or user content (see lib/sentry-privacy.ts and lib/sentry-scrub.ts).
  ...SENTRY_PRIVACY_OPTIONS,

  integrations: [
    scrubTraceHeaderIntegration,
    // HTTP integration for tracing requests
    Sentry.httpIntegration(),
  ],

  beforeSend(event) {
    // Don't send events in development
    if (process.env.NODE_ENV === "development") {
      console.log("[Sentry] Server event captured (not sent in dev):", event.message || event.exception?.values?.[0]?.value);
      return null;
    }
    // ALERT-FEISHU: server error spikes go to the Owner's Feishu group (lib/sentry-error-spike.ts).
    return countServerError(scrubErrorEvent(event));
  },
});
