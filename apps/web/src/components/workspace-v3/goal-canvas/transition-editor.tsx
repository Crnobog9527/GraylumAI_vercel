/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useState } from 'react';
import { addDays, GROWTH_PLATFORMS, type GrowthPlatform } from '@repo/api/src/shared/growth';
import { transitionCommand, type TransitionDetail, type TransitionCommand, type StageOption } from '@repo/api/src/shared/growth';
import { PLATFORMS } from '../platforms';
import { formatGoal as fmt } from './adjustment';
import h from './history.module.css';
import s from './goals.module.css';

type Choices = TransitionCommand['choices'];
type Pick = NonNullable<Choices[GrowthPlatform]>;
type Plan = NonNullable<TransitionCommand['plan']>;
type Props = { data: TransitionDetail; preview: (p: TransitionCommand) => void; refreshing: boolean };

const explanation = {
  no_goal: '上段未设目标，可手动填写本段目标。',
  incomplete: '实绩尚未读全，暂不建议调整。',
  no_plan: '上段没有可比较的计划条数，暂不建议调整。',
  after_hit: '爆款之后的普通帖不足 3 条，暂不建议调整。',
  few: '普通帖不足 5 条，暂不建议调整。',
  steady: '表现未达到调整条件，建议沿用基线。',
  rise: '普通帖表现持续高于计划，可以调高目标。',
  low: '普通帖表现偏低，建议按近期水平再提高一成后估算。',
};

function Choice({ platform, row, pick, select }: { platform: GrowthPlatform; row: StageOption; pick: Pick; select: (p: Pick) => void }) {
  const name = PLATFORMS[platform].name;
  return <fieldset className={h.platform}>
    <legend>{name} · {platform === 'x' ? '展示' : '播放'}目标</legend>
    {row.target !== null && row.baseline !== null &&
      <p>上段 {fmt(row.target)}{row.span && row.span < 4 && '（按有效 ' + row.span + ' 周折算）'} · 下段基线 {fmt(row.baseline)}</p>}
    {!row.bindingId ? <p role="alert">平台定位待核对。可回定位画布处理，或明确选择本段不设目标。</p> :
      <><small>{row.typical !== null && <>最近 {row.sample} 条普通帖的中位数为 {fmt(row.typical)}，上段计划 {row.frequency} 条。</>}
        {row.reason === 'low' && row.typical === 0 ?
          '暂时无法估算正目标，可以保留基线或自己修改。' : explanation[row.reason]}
        {row.outliers > 0 && ' 已排除 ' + row.outliers + ' 条爆款，实绩照计。'}</small>
        {row.suggested && <label><input type="checkbox" checked={pick.mode === 'suggested'}
          onChange={e => select({ mode: e.target.checked ? 'suggested' : 'keep' })} />
          采用 {name} 建议 {fmt(row.suggested)}</label>}
      </>}
    <div className={h.actions}>
      {row.baseline !== null && <label><input type="radio" name={platform}
        checked={pick.mode === 'keep'} onChange={() => select({ mode: 'keep' })} />保留基线</label>}
      {row.bindingId && <label><input type="radio" name={platform} checked={pick.mode === 'custom'}
        onChange={() => select({ mode: 'custom', total: row.baseline ?? 0 })} />自己修改</label>}
      <label><input type="radio" name={platform} checked={pick.mode === 'omit'}
        onChange={() => select({ mode: 'omit' })} />本段不设目标</label>
    </div>
    {pick.mode === 'custom' && <label>{name} 新目标
      <input type="number" min={10} max={1000000000} value={pick.total || ''} step={10}
        onChange={e => select({ mode: 'custom', total: Number(e.target.value) })} />次，按十位取整</label>}
  </fieldset>;
}

export function TransitionEditor({ data, preview, refreshing }: Props) {
  const { stage, today, businessId, transition: { options, previewHash } } = data;
  const platforms = GROWTH_PLATFORMS.filter(k => options[k]);
  const [choices, choose] = useState<Choices>(() => Object.fromEntries(platforms.map(k =>
    [k, { mode: options[k]?.baseline == null ? 'omit' : 'keep' }])));
  const [startsOn, start] = useState(today);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [error, warn] = useState('');
  const active = platforms.filter(k => choices[k]?.mode !== 'omit');
  const update = (i: number, row: Plan[number]) => setPlan(old => old?.map((x,j) => j === i ? row : x) ?? null);
  const latest = addDays(today,60);
  const first = startsOn >= today && startsOn <= latest ? startsOn : today;
  const last = addDays(first,27);

  function prepare() {
    if (!active.length) return warn('请至少为一个平台设定正目标。');
    if (active.some(k => !options[k]?.bindingId)) return warn('请核对平台定位，或明确选择本段不设目标。');
    if (startsOn !== first) return warn('请选择今天起 60 天内的开始日期。');
    const picks = { ...choices };
    for (const k of active) {
      const pick = picks[k];
      if (pick?.mode !== 'custom') continue;
      if (!Number.isInteger(pick.total) || pick.total < 10 || pick.total > 1_000_000_000)
        return warn('请输入 10 至 10 亿之间的整数。');
      picks[k] = { mode: 'custom', total: Math.round(pick.total / 10) * 10 };
    }
    const request = transitionCommand.safeParse({ businessId, stageId: stage.id, number: stage.number + 1, today, startsOn,
      timeZone: stage.timeZone, previewHash, requestId: crypto.randomUUID(), choices: picks, plan });
    if (!request.success) return warn('请补齐新计划的题目，核对日期和目标平台。');
    warn('');
    preview(request.data);
  }

  return <div className={h.recap}>
    <h3>第 {stage.number + 1} 阶段 · 未来四周</h3>
    <p>{stage.number === 1 ? '基线按上段目标上调 15% 后取整。' : '基线沿用上段目标，按十位取整。'}
      不勾建议会保留基线。若要暂停一个平台，请选「本段不设目标」。</p>
    <label>开始日期 <input type="date" min={today} max={latest} value={startsOn} onChange={e => start(e.target.value)} />
      至 {last}（{stage.timeZone}）</label>
    {platforms.map(k => <Choice key={k} platform={k} row={options[k]!} pick={choices[k]!} select={pick => {
      choose({ ...choices, [k]: pick });
      if (pick.mode === 'omit') setPlan(plan?.map(x => ({ ...x, platforms: x.platforms.filter(p => p !== k) })) ?? null);
    }} />)}
    <label><input type="checkbox" checked={plan !== null} onChange={e => setPlan(e.target.checked ?
      [{ title: '', platforms: active, plannedOn: first }] : null)} />同时确认新计划</label>
    {plan ? <>
      {plan.map((x,i) => <fieldset key={i} className={h.platform}>
        <legend>新计划 {i + 1}</legend>
        <label>题目 <input type="text" maxLength={200} value={x.title} onChange={e => update(i,{ ...x, title:e.target.value })} /></label>
        <label>提醒日期 <input type="date" min={first} max={last} value={x.plannedOn}
          onChange={e => update(i,{ ...x, plannedOn:e.target.value })} /></label>
        <div className={h.actions}>
          {active.map(k => <label key={k}><input type="checkbox" checked={x.platforms.includes(k)}
            onChange={e => update(i,{ ...x, platforms:e.target.checked ? x.platforms.concat(k) : x.platforms.filter(p => p !== k) })} />
            {PLATFORMS[k].name}</label>)}
          <button className={s.link} onClick={() => setPlan(plan.length === 1 ? null : plan.filter((_,j) => i !== j))}>移除这一项</button>
        </div>
      </fieldset>)}
      {plan.length < 100 && <button className={s.link}
        onClick={() => setPlan([...plan,{ title: '', platforms: active, plannedOn: first }])}>再加一项</button>}
    </> : <small>只确认目标，不会自动复制旧选题或排期。</small>}
    {error && <p role="alert">{error}</p>}
    <button className={h.primary} disabled={refreshing} onClick={prepare}>预览下一阶段</button>
  </div>;
}
