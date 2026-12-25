/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it } from 'vitest';
import { handbookSchema } from './funnel';
import { COACH_CONTRACT } from '../../turn/review';
import { checkOutput, evidenceRefs } from './output';
import { buildPack } from './pack';
import { packRowsSchema } from './rows';
import { generateDataset } from './simulatedDataset';
import { packRowsFor, simId } from './testRows';

/** The pack is plain JSON once built; tests read it as such. */
const loose = (pack: object) => JSON.parse(JSON.stringify(pack));
const NOW = Date.parse('2026-10-27T00:00:00Z');
const data = generateDataset({ asOf: '2026-10-27' });
const rowsC = packRowsSchema.parse(packRowsFor(data, data.accounts.find(a => a.key === 'C')!, { untagged: 60 }));
const full = loose(buildPack({ rows: { ...rowsC, diagnostics: [] }, cadence: 'weekly', businessId: simId('C'), now: NOW,
  handbooks: new Map() }));
const handbook = handbookSchema.parse({ platform: 'douyin', version: 't', calibration: 'owner_confirmed', labels: {},
  funnel: [{ layer: 'hook', name: '开头', keys: ['bounce_2s'], basics: true, pass: { bounce_2s: { max: 0.5 } } }] });
const rowsA = packRowsSchema.parse(packRowsFor(data, data.accounts.find(a => a.key === 'A')!));
const basics = loose(buildPack({ rows: rowsA, cadence: 'weekly', businessId: simId('A'), now: NOW,
  handbooks: new Map([['douyin', handbook]]) }));
const post = full.this_period.settled_posts[0].post_id as string;
const good = { kind: 'tactic', layer: null, hypothesis: '城市探店在小红书更强', action: '下两周小红书探店 2 条', metric: 'views',
  target: { mult: 1.3 }, match: { pillar_key: 'p3', platform: 'xiaohongshu' }, evidence: { post_ids: [post], metrics: [] } };
const block = (o: unknown) => `正文第一段。\n\n\`\`\`coach_json\n${JSON.stringify(o)}\n\`\`\``;
const out = (o: Record<string, unknown>, pack: typeof full = full) => checkOutput(block({ version: 2, mode: pack.mode, ...o }), pack);

describe('coach_json checks (RC-2)', () => {
  it('keeps the prose, strips the block and accepts a cited, measurable experiment', () => {
    const r = out({ experiments: [good] });
    expect(r.body).toBe('正文第一段。');
    expect(r).toMatchObject({ parsed: true, mode_mismatch: false, rejected: [] });
    expect(r.experiments).toHaveLength(1);
  });

  it('evidence metrics are the full references of the pack: bare metric names are refused, the documented forms are accepted (staging 2026-11-03)', () => {
    // What the model wrote on staging, without having been told the forms: it cited posts and bare metric names, and every experiment was dropped.
    const bare = out({ experiments: [{ ...good, evidence: { post_ids: [post], metrics: ['views', 'er'] } }] });
    expect(bare.experiments).toHaveLength(0);
    expect(bare.rejected).toEqual([{ path: 'experiments.0', reason: 'no_evidence' }]);
    const refs = [...evidenceRefs(full).metrics];
    const ok = out({ experiments: [{ ...good, evidence: { post_ids: [post], metrics: [refs.find(r => r.startsWith('scoreboard:'))!] } }] });
    expect(ok).toMatchObject({ rejected: [] });
    expect(ok.experiments).toHaveLength(1);
    // Posts alone are enough, and an empty citation is not.
    expect(out({ experiments: [{ ...good, evidence: { post_ids: [post], metrics: [] } }] }).experiments).toHaveLength(1);
    expect(out({ experiments: [{ ...good, evidence: { post_ids: [], metrics: [] } }] }).experiments).toHaveLength(0);
  });

  it('the instructions give every kind of reference the pack can offer, so what the check accepts cannot drift from what the model is told', () => {
    const template = (ref: string) => {
      const [kind, a, b] = ref.split(':');
      if (kind === 'scoreboard' || kind === 'history') return `${kind}:<支柱key>:<平台>`;
      if (kind === 'stage') return a === 'followers' ? 'stage:followers:<平台>' : `stage:${a}`;
      if (kind === 'ledger') return 'ledger:<实验id>';
      if (kind === 'diagnostics') return b === undefined ? ref : 'diagnostics:<作品id>:<指标名>';
      return ref;
    };
    const seen = new Set<string>();
    for (const pack of [full, basics, loose(buildPack({ rows: rowsA, cadence: 'monthly', businessId: simId('A'), now: NOW, handbooks: new Map() }))])
      for (const ref of evidenceRefs(pack).metrics) seen.add(template(ref));
    expect([...seen].length).toBeGreaterThanOrEqual(4);
    for (const form of seen) expect(COACH_CONTRACT, form).toContain(form);
    // And the two kinds of experiment are told apart: a multiple for a tactic, a line and a funnel layer for a basics experiment.
    expect(COACH_CONTRACT).toContain('target 写 {"mult"');
    expect(COACH_CONTRACT).toContain('{"max":数值} 或 {"min":数值}');
    expect(COACH_CONTRACT).toContain('没有 stuck_layer 就只提 tactic');
  });

  it('a missing or broken block keeps the prose and records nothing', () => {
    // an unclosed block (cut off at the output limit) never reaches the body
    expect(checkOutput('正文\n```coach_json\n{"mode":"full","dia', full)).toMatchObject({ body: '正文', parsed: false });
    expect(checkOutput('只有正文', full)).toMatchObject({ body: '只有正文', parsed: false, rejected: [{ reason: 'no_block' }] });
    expect(checkOutput('正文\n```coach_json\n{oops\n```', full).rejected).toEqual([{ path: '', reason: 'json' }]);
    expect(checkOutput(block({ version: 1 }), full).rejected).toEqual([{ path: '', reason: 'shape' }]);
  });

  it.each([
    ['no evidence', { ...good, evidence: { post_ids: [], metrics: [] } }, 'no_evidence'],
    ['a post that is not in the pack', { ...good, evidence: { post_ids: [simId('nope')], metrics: [] } }, 'no_evidence'],
    ['a metric reference that is not in the pack', { ...good, evidence: { post_ids: [], metrics: ['scoreboard:p9:x'] } }, 'no_evidence'],
    ['an unknown pillar', { ...good, match: { pillar_key: 'p9' } }, 'unknown_pillar'],
    ['a target that cannot be measured', { ...good, target: {} }, 'metric_or_target'],
    ['both a multiple and a line as the target', { ...good, target: { mult: 1.5, min: 1000 } }, 'metric_or_target'],
    ['a rate metric in a day-7 experiment', { ...good, metric: 'bounce_2s' }, 'metric_or_target'],
    ['a kind this cadence may not propose', { ...good, kind: 'pillar_mix' }, 'kind_not_allowed'],
  ])('rejects an experiment with %s', (_name, experiment, reason) => {
    const r = out({ experiments: [experiment] });
    expect(r.experiments).toEqual([]);
    expect(r.rejected).toEqual([{ path: 'experiments.0', reason }]);
  });

  it('caps experiments, one per pillar, and drops proposals this cadence may not make', () => {
    const other = { ...good, match: { pillar_key: 'p1', platform: 'xiaohongshu' } }, third = { ...good, match: { pillar_key: 'p2', platform: 'xiaohongshu' } };
    const r = out({ experiments: [good, { ...good }, other, third, { ...good, match: { pillar_key: 'p1', platform: 'x' } }],
      strategy_proposal: { summary: '换赛道', evidence: { post_ids: [post] } }, stage_suggestion: 'growing',
      pillar_mix_proposal: { target: { p1: 1 }, evidence: { post_ids: [post] } } });
    expect(r.experiments.map(e => e.match.pillar_key)).toEqual(['p3', 'p1', 'p2']);
    expect(r.rejected.map(x => `${x.path}:${x.reason}`)).toEqual(['experiments.1:pillar_repeated', 'experiments.4:too_many',
      'pillar_mix_proposal:not_this_cadence', 'strategy_proposal:not_this_cadence', 'stage_suggestion:not_this_cadence']);
  });

  it('an experiment must name its platform', () => {
    const r = out({ experiments: [{ ...good, match: { pillar_key: 'p3' } }] });
    expect(r.experiments).toEqual([]);
    expect(r.rejected.map(x => `${x.path}:${x.reason}`)).toEqual(['experiments.0:platform_required']);
  });

  it('a long-run experiment with a funnel layer is rejected: it would be settled as a rate experiment', () => {
    const r = out({ experiments: [{ ...good, layer: 'hook' }] });
    expect(r.experiments).toEqual([]);
    expect(r.rejected.map(x => `${x.path}:${x.reason}`)).toEqual(['experiments.0:metric_or_target']);
  });

  it('only tags untagged posts with known pillars and only annotates reviewed experiments', () => {
    const untagged = full.untagged_posts[0].post_id;
    const r = out({ tags: [{ post_id: untagged, pillar_key: 'p2' }, { post_id: untagged, pillar_key: 'p9' }, { post_id: post, pillar_key: 'p1' }],
      verdict_notes: [{ experiment_id: full.ledger.to_review[0].id, note: '平台整体限流，这期不算' }, { experiment_id: simId('x'), note: 'x' }] });
    expect(r.tags).toEqual([{ post_id: untagged, pillar_key: 'p2' }]);
    expect(r.verdict_notes).toHaveLength(1);
    expect(r.rejected.map(x => x.path)).toEqual(['verdict_notes.1', 'tags.1', 'tags.2']);
  });

  it('basics only: basics experiments with a layer and a rate line; the stuck layer cannot be changed', () => {
    expect(basics.mode).toBe('basics_only');
    const diagnosed = basics.diagnostics.posts[0];
    const basicsExperiment = { kind: 'basics', layer: 'hook', hypothesis: '开头是自我介绍，2 秒就走', action: '下 2 条开头用场景+数字',
      metric: 'bounce_2s', target: { max: 0.5 }, match: { pillar_key: 'p1', platform: 'douyin' },
      evidence: { post_ids: [diagnosed.post_id], metrics: [`diagnostics:${diagnosed.post_id}:bounce_2s`] } };
    const r = out({ experiments: [basicsExperiment, basicsExperiment, basicsExperiment, good],
      diagnoses: [{ post_id: diagnosed.post_id, stuck_layer: 'hook', problem_span: '大家好，我是小林', rewrite: ['改写一'] },
        { post_id: diagnosed.post_id, stuck_layer: 'complete', problem_span: 'x', rewrite: ['y'] }] }, basics);
    expect(r.experiments).toHaveLength(2);
    expect(r.diagnoses).toHaveLength(1);
    expect(r.rejected.map(x => `${x.path}:${x.reason}`)).toEqual(['diagnoses.1:stuck_layer_changed', 'experiments.2:too_many',
      'experiments.3:too_many']);
    expect(checkOutput(block({ version: 2, mode: 'full' }), basics).mode_mismatch).toBe(true);
  });
});

describe('platform names in the prose (staging 2026-11-04: TikTok data written up as Douyin)', () => {
  const withPlatforms = (platforms: Record<string, string>) => ({ ...full, platforms }) as typeof full;
  const prose = (text: string, platforms: Record<string, string>) => checkOutput(`${text}\n\n\`\`\`coach_json\n${JSON.stringify({ version: 2, mode: full.mode })}\n\`\`\``,
    withPlatforms(platforms));
  const reasons = (r: ReturnType<typeof checkOutput>) => r.rejected.map(x => `${x.path}:${x.reason}`);

  it('the pack lists the display name of every platform it has data for', () => {
    expect(full.platforms).toEqual(Object.fromEntries(Object.keys(full.platforms).map(code => [code, expect.any(String)])));
    expect(Object.keys(full.platforms).length).toBeGreaterThan(0);
    expect(buildPack({ rows: { ...rowsC, facts: [], recent: [], diagnostics: [], accounts: [], followers: [], experiments: [] }, cadence: 'weekly',
      businessId: simId('C'), now: NOW, handbooks: new Map() }).platforms).toEqual({});
  });

  it('naming Douyin when the pack only has TikTok is reported, the prose is kept', () => {
    const r = prose('《我花三个月才想明白的事》（抖音）表现最好。', { tiktok: 'TikTok' });
    expect(reasons(r)).toEqual(['body:platform_not_in_pack:douyin']);
    expect(r.body).toContain('抖音');
  });

  it('the names the pack gives pass, and so does a TikTok business account for TikTok', () => {
    expect(reasons(prose('TikTok 和小红书都发了。', { tiktok: 'TikTok', xiaohongshu: '小红书' }))).toEqual([]);
    expect(reasons(prose('TikTok 上的作品更好。', { tiktok_business: 'TikTok 商业号' }))).toEqual([]);
    expect(reasons(prose('tiktok 上的作品', { douyin: '抖音' }))).toEqual(['body:platform_not_in_pack:tiktok']);
  });

  it('the one-letter name X is not searched for, and a pack without the field is not checked', () => {
    expect(reasons(prose('Next 周继续，extra 数据。', { tiktok: 'TikTok' }))).toEqual([]);
    expect(reasons(checkOutput(block({ version: 2, mode: full.mode }).replace('正文第一段', '抖音第一段'), { ...full, platforms: undefined } as typeof full))).toEqual([]);
  });

  it('a platform named only by an experiment of the ledger is allowed, and a broken block still gets the check', () => {
    const rowsX = packRowsSchema.parse({ ...rowsC, facts: [], recent: [], diagnostics: [], accounts: [], followers: [],
      experiments: [{ ...rowsC.experiments[0], match: { pillar_key: 'p1', platform: 'bluesky' } }] });
    expect(rowsC.experiments.length).toBeGreaterThan(0);
    expect(buildPack({ rows: rowsX, cadence: 'weekly', businessId: simId('C'), now: NOW, handbooks: new Map() }).platforms).toHaveProperty('bluesky');
    const broken = checkOutput('抖音表现好。\n\n```coach_json\n{oops\n```', withPlatforms({ tiktok: 'TikTok' }));
    expect(reasons(broken)).toEqual(['body:platform_not_in_pack:douyin', ':json']);
  });

  it('the instructions tell the model the same: names from the pack, no unused reference lines', () => {
    expect(COACH_CONTRACT).toContain('不同平台的名字不得互换');
    expect(COACH_CONTRACT).toContain('没有用到的参考线');
  });
});

it('allows an impressions trend citation only when the pack contains it and explains save coverage', () => {
  const key = 'stage:day7_impressions_trend';
  expect(evidenceRefs({ ...full, stage: { ...full.stage, day7_impressions_trend: null } }).metrics.has(key)).toBe(false);
  expect(evidenceRefs(full).metrics.has(key)).toBe(true);
  expect(evidenceRefs({ ...full, stage: { ...full.stage, day7_impressions_trend: { x: { change: 0.1 } } } }).metrics.has(key)).toBe(true);
  expect(COACH_CONTRACT).toContain(key);
  expect(COACH_CONTRACT).toContain('er_includes_saves');
});
