/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { withStaticSpan, type getClient, type init } from '@sentry/nextjs';
import { scrubBreadcrumb, scrubStaticSpan, scrubTransactionEvent, scrubUrl } from './sentry-scrub';

/** The envelope's trace header repeats the raw page or element name outside the event, where no beforeSend hook sees it. */
export const scrubTraceHeaderIntegration = {
  name: 'ScrubTraceHeader',
  setup(client: NonNullable<ReturnType<typeof getClient>>) {
    client.on('createDsc', header => {
      if (header.transaction) header.transaction = scrubUrl(header.transaction);
    });
  },
};

type PrivacyKeys = 'dataCollection' | 'attachStacktrace' | 'traceLifecycle' | 'integrations' | 'beforeBreadcrumb'
  | 'beforeSendTransaction' | 'beforeSendSpan';

/**
 * DATA-ERASURE E7: shared by the browser, Node and Edge initializers.
 * Sentry 11 collects user info, headers, bodies, query data and AI inputs/outputs unless each category is turned off.
 * Its default span streaming also never calls beforeSendTransaction, so the static lifecycle stays on: transactions pass
 * scrubTransactionEvent, and spans sent on their own (INP) pass scrubStaticSpan.
 */
export const SENTRY_PRIVACY_OPTIONS: Pick<NonNullable<Parameters<typeof init>[0]>, PrivacyKeys> = {
  dataCollection: {
    userInfo: false,
    cookies: false,
    httpHeaders: { request: false, response: false },
    httpBodies: [],
    urlQueryParams: false,
    genAI: { inputs: false, outputs: false },
    mcp: { inputs: false, outputs: false },
    databaseQueryData: false,
    queues: false,
    graphQL: { document: false, variables: false },
    stackFrameVariables: false,
    frameContextLines: 0,
  },
  // Messages keep grouping by their fixed code, as in v10.
  attachStacktrace: false,
  traceLifecycle: 'static',
  integrations: [scrubTraceHeaderIntegration],
  beforeBreadcrumb: scrubBreadcrumb,
  beforeSendTransaction: scrubTransactionEvent,
  beforeSendSpan: withStaticSpan(scrubStaticSpan),
};
