/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { PLATFORM_METRIC, type GrowthPlatform } from './platforms';

const LOW = 0.8, HIGH = 1.2, MIN_POSTS = 5, MIN_SCREENSHOTS = 3;
export const changes = {
  opening: ['开头先说观众能得到什么，再解释怎么做到', '开头先展示结果，再交代背景'],
  ending: ['结尾只问一个问题，让人愿意留言', '结尾请观众分享自己的做法'],
  title: ['标题直接写出观众能得到的结果', '标题用观众遇到的问题开场'],
  cover: ['封面只留一个重点，几个字说清楚', '封面突出最终效果'],
  format: ['改用前后对比来说明做法', '用实际案例代替抽象解释'],
  length: ['缩短铺垫，把重点往前放', '删去重复解释，让节奏更紧凑'],
  direction: ['按计划换方向，先不改拍法', '按计划换一个例子，先不改拍法'],
} as const;
export type Part = keyof typeof changes;
export type Fact = {
  name: string; value: number; median: number | null; count: number;
  source: 'computed' | 'platform' | 'user' | 'screenshot' | 'handbook';
};
export type Advice = {
  key: string; variable: Part | null; change: string; metric: string; confidence: 'data' | 'early' | 'guess';
  facts: Fact[]; reason: string; rule: '1' | '2' | '3a' | '3b' | '4' | '5' | '6' | '7'; hint?: boolean;
};
export type AdviceInput = {
  platform: GrowthPlatform; mature: boolean; day7: Fact[]; latest: Fact[]; tried: string[];
  direction?: string | null; hasShot?: boolean;
  next: { id: string; direction?: string | null; phase: 'direction' | 'opening' | 'length' } | null;
  current: { variable: string; change: string; metric: string; results: number; lessonId: string } | null;
  handbook: boolean; screenshots: Fact[]; screenshotCount: number;
};
const funnel: Record<string, Part[]> = {
  impressions_ctr: ['title', 'cover'], bounce_2s: ['opening'], retain_3s: ['opening'], retain_5s: ['opening'],
  retain_30s: ['length'], avg_watch_seconds: ['length'], avg_watch_pct: ['length'], complete_rate: ['length'],
  comment_rate: ['ending'], save_rate: ['format'], share_rate: ['format'], follow_rate: ['format'], profile_visit_rate: ['format'],
};
const low = (f: Fact) => f.median !== null && (f.name === 'bounce_2s' ? f.value > f.median / LOW : f.value < LOW * f.median);
const exhausted = '能试的几处都试过了，可以和教练商量换个方向';
export function reviewAdvice(input: AdviceInput): Advice[] {
  const { platform, current, next, day7, screenshots, handbook } = input;
  const reach = PLATFORM_METRIC[platform];
  const order: Part[] = ['opening', 'title', 'cover', 'ending', 'format', 'length'];
  const out: Advice[] = [];
  const tried = new Set(input.tried);
  const add = (variable: Part, rule: Advice['rule'], confidence: Advice['confidence'], facts: Fact[], reason: string) => {
    if (out.filter(c => c.variable).length >= 5 || out.some(c => c.variable === variable) || (variable === 'cover' && platform === 'x')) return;
    const texts = changes[variable];
    const index = variable === 'direction' ? Number(!!input.direction && input.direction === next?.direction)
      : texts.findIndex(text => !tried.has(text));
    if (index < 0 && rule !== '2') return;
    const repeat = rule === '2' ? current : null;
    out.push({ key: repeat ? 'continue' : variable + '-' + index, rule, variable, confidence, facts, reason,
      change: repeat?.change ?? texts[index]!, metric: repeat?.metric ?? (variable === 'ending' ? 'comments' : reach),
      ...(rule === '5' && !input.hasShot && (handbook || input.screenshotCount >= MIN_SCREENSHOTS) ? { hint: true } : {}) });
  };
  const note = (rule: '4' | '7', reason: string) => {
    out.push({ key: 'wait', rule, variable: null, confidence: 'guess', reason, change: '', metric: '', facts: [] });
  };
  if (next?.phase === 'direction') add('direction', '1', 'data', [],
    input.direction && next.direction === input.direction ? '下一条和这条的方向相同' : '下一条还在试方向');
  if (current && current.results < 3 && order.some(k => k === current.variable)) {
    add(current.variable as Part, '2', 'data', [{ name: 'results', value: current.results, count: 0, median: null, source: 'computed' }],
      '真实结果还不足三条，接着试同一处');
  }
  // Confirmed handbook layers arrive in diagnosis order. Other platforms use the common funnel.
  for (const name of handbook ? screenshots.map(f => f.name) : Object.keys(funnel)) {
    if (!Object.hasOwn(funnel, name)) continue;
    const fact = screenshots.find(f => f.name === name);
    if (!fact || !(handbook ? fact.source === 'handbook' : fact.count >= MIN_SCREENSHOTS && low(fact))) continue;
    const parts = name === 'impressions_ctr' && platform === 'x' ? ['title', 'opening'] as const : funnel[name]!;
    for (const part of parts) add(part, handbook ? '3a' : '3b', handbook ? 'data' : 'early', [fact],
      handbook ? '后台截图未达到手册参考线' : '后台截图与以往同项数据有差距');
  }
  if (!out.length && !input.mature) note('4', '还不到 7 天，数据稳定后再判断');
  const base = day7.find(f => f.name === reach);
  const enough = input.mature && base && base.count >= MIN_POSTS && base.median !== null;
  const comparable = day7.filter(f => f.count >= MIN_POSTS && f.median !== null);
  const weak = comparable.filter(low);
  const below = (key: string) => weak.some(f => f.name === key);
  if (enough && weak.length) {
    const suggest = (part: Part) => add(part, '5', 'early', comparable, '第七天的数据低于平时，可以先试');
    if (below(reach) && below('engage_rate')) suggest('opening');
    if (below('comment_rate')) suggest('ending');
    if (below(reach)) suggest(platform === 'youtube' && !below('engage_rate') ? 'title' : 'opening');
    if ((!below(reach) && below('engage_rate')) || below('share_rate') || below('save_rate')) suggest('format');
  }
  const strong = enough && !weak.length && comparable.some(f => f.value > 0 && f.value >= HIGH * f.median!);
  const available = order.filter(k => (k !== 'title' || platform === 'youtube') && (k !== 'cover' || platform !== 'x')
    && changes[k].some(text => !tried.has(text)));
  if (!available.length && !out.some(x => x.variable)) {
    out.length = 0;
    note('7', exhausted);
    return out;
  }
  if (!out.length && enough && weak.length) note('7', '偏低的这几处都试过了');
  const fresh = available.find(k => !changes[k].some(text => tried.has(text)));
  const reason = !input.mature ? '还不到 7 天，只是猜想' : !base ? '还没有数据，只是猜想'
    : !enough ? '可比的作品还不够，只是猜想' : weak.length ? '这处和偏低的指标没有直接对应，只是猜想'
      : '和平时差不多，看不出该先改哪里';
  // Pick a new part first. Fill remaining places in the original platform order before adding format and length.
  const first = !out.length && fresh;
  for (const part of first ? [first, ...available] : available) {
    if (strong) add(part, '6', 'early', comparable, changes[part].some(text => tried.has(text))
      ? '保留这个方向，换个做法再试' : '保留这个方向，只试一处还没试过的');
    else add(part, '7', 'guess', input.mature && base ? day7 : [], reason);
  }
  return out;
}
