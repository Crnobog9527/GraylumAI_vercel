/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it, vi } from 'vitest';

const module = vi.hoisted(() => ({ moduleModelAdmission: vi.fn() }));
vi.mock('../turn/admission/moduleModelAdmission', () => module);
import { admissionStatus } from './status';

const profile = (model: string, reference: string, extra: Record<string, unknown> = {}) => ({ model, endpointTag: `${model}/fp8`,
  purposes: ['ordinary', 'skill'], evidence: { reference }, ...extra });

function db(settings: Record<string, unknown>, models: Array<{ id: string; model_id: string; is_active: string }>) {
  return { from(table: string) {
    if (table === 'ai_models') return { select: () => ({ order: async () => ({ data: models, error: null }) }) };
    return { select: () => ({ eq: (_: string, key: string) => ({ maybeSingle: async () => ({
      data: key in settings ? { value: settings[key] } : null, error: null }) }) }) };
  } } as never;
}

it('reports each model by its profile, the module check, the last result in Chinese and the running progress', async () => {
  // The schema is checked by its own tests; here only the shape the status reads matters.
  const parse = await import('../turn/admission/paygHostPolicy');
  vi.spyOn(parse.paygProductionSettings, 'safeParse').mockReturnValue({ success: true, data: { enabled: true, profiles: [
    profile('v/a', 'model-admit-run-1'), profile('v/b', 'payg-665', { evidenceSource: { model: 'v/a' } }),
    profile('v/c', 'x'), profile('v/c', 'y'),
  ] } } as never);
  module.moduleModelAdmission.mockImplementation(async (_: unknown, id: string) => ({ ok: id === 'a' }));
  const view = await admissionStatus(db({
    runtime_payg: {},
    model_admission: { enabled: true, maxRunUsd: '20' },
    model_admission_runs: { version: 1, active: null, last: { d: { runId: '00000000-0000-4000-8000-0000000000aa', model: 'v/d',
      endpointTag: 'v/d/fp8', status: 'failed', reason: 'cost_over_bound', spentUsd: '3.2', unknownCostSamples: 0, passed: 10, samples: 74, finishedAt: '2026-12-08T00:00:00Z' } } },
  }, [
    { id: 'a', model_id: 'v/a', is_active: 'true' }, { id: 'b', model_id: 'v/b', is_active: 'true' },
    { id: 'c', model_id: 'v/c', is_active: 'true' }, { id: 'd', model_id: 'v/d', is_active: 'false' },
  ]));
  expect(view).toMatchObject({ enabled: true, maxRunUsd: '20', paygEnabled: true, active: null });
  const [a, b, c, d] = view.models;
  expect(a).toMatchObject({ usableForChat: true, profile: { source: 'run', borrowed: false, purposes: ['ordinary', 'skill'] } });
  expect(b).toMatchObject({ usableForChat: false, profile: { source: 'earlier', borrowed: true } });
  // Two profiles of one model are no profile (the billing path refuses them too).
  expect(c).toMatchObject({ profile: null, usableForChat: false });
  // An inactive model is never reported usable, and the module check is not asked.
  expect(d).toMatchObject({ profile: null, usableForChat: false, last: { status: 'failed', spentUsd: '3.2' } });
  expect(d!.last!.reason).toContain('实际费用超过了预先算好的上限');
  expect(module.moduleModelAdmission).not.toHaveBeenCalledWith(expect.anything(), 'd');
});

it('a broken setting shows nothing admitted and the switch off, instead of failing the page', async () => {
  vi.restoreAllMocks();
  const view = await admissionStatus(db({ runtime_payg: { nonsense: true } }, [{ id: 'a', model_id: 'v/a', is_active: 'true' }]));
  expect(view).toMatchObject({ enabled: false, maxRunUsd: null, paygEnabled: false, active: null,
    models: [{ modelId: 'a', profile: null, usableForChat: false, last: null }] });
});
