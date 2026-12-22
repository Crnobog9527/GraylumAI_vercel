import * as Sentry from '@sentry/nextjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SENTRY_PRIVACY_OPTIONS } from './sentry-privacy';
import { scrubErrorEvent } from './sentry-scrub';

/** Runs the real SDK and reads what would leave the process, so a new SDK default or a hook it stops calling turns this red. */
const sent: string[] = [];
const SECRET = 'user-secret-7731';
const bodyText = (body: string | Uint8Array) => (typeof body === 'string' ? body : new TextDecoder().decode(body));

beforeAll(() => {
  Sentry.init({
    dsn: 'https://public@o0.ingest.sentry.io/1',
    environment: 'test',
    tracesSampleRate: 1,
    ...SENTRY_PRIVACY_OPTIONS,
    beforeSend: scrubErrorEvent,
    transport: (options: Parameters<typeof Sentry.createTransport>[0]) => Sentry.createTransport(options, async request => {
      sent.push(bodyText(request.body));
      return { statusCode: 200 };
    }),
  });
});
afterAll(async () => { await Sentry.close(1000); });

async function capture(run: () => void) {
  sent.length = 0;
  run();
  await Sentry.flush(2000);
  return sent.join('\n');
}

describe('what the real Sentry SDK sends (DATA-ERASURE E7)', () => {
  it('sends errors without user, request or message content', async () => {
    const out = await capture(() => Sentry.withScope(scope => {
      scope.setUser({ id: SECRET, email: `${SECRET}@example.com`, ip_address: '203.0.113.9' });
      scope.setExtra('draft', SECRET);
      Sentry.captureException(new Error(`BILLING_FAILED: ${SECRET}`));
    }));
    expect(out).toContain('BILLING_FAILED');
    expect(out).not.toContain(SECRET);
    expect(out).not.toContain('203.0.113.9');
  });

  it('sends transactions through the scrubber, with AI and database spans reduced', async () => {
    const out = await capture(() => Sentry.startSpan({ name: `GET /app/runtime/${SECRET}`, op: 'http.server', attributes: { note: SECRET } }, () => {
      Sentry.startSpan({ name: SECRET, op: 'gen_ai.chat', attributes: { 'gen_ai.input.messages': SECRET, 'gen_ai.request.model': 'model-a' } }, () => undefined);
      Sentry.startSpan({ name: `select ${SECRET}`, op: 'db', attributes: { 'db.query.text': SECRET } }, () => undefined);
    }));
    expect(out).toContain('GET /app/runtime/:param');
    expect(out).toContain('model-a');
    expect(out).not.toContain(SECRET);
  });

  it('scrubs a span sent on its own, which skips beforeSendTransaction', async () => {
    const out = await capture(() => Sentry.withScope(scope => {
      scope.setUser({ id: SECRET });
      Sentry.startInactiveSpan({
        name: `button[aria-label="${SECRET}"]`,
        op: 'ui.interaction.click',
        attributes: {
          'browser.web_vital.inp.value': 120,
          'browser.web_vital.inp.target': SECRET,
          'sentry.transaction': `/app/runtime/${SECRET}`,
          'user_agent.original': SECRET,
        },
        experimental: { standalone: true },
      }).end();
    }));
    expect(out).toContain('browser.web_vital.inp.value');
    expect(out).toContain('/app/runtime/:param');
    expect(out).not.toContain(SECRET);
  });
});
