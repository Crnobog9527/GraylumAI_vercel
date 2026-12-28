/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { ScheduleChange, ScheduleRow, ScheduleWall } from '@repo/api/src/shared/growth';
import { offsetLabel, offsets, wallValue } from './time';
import { PLATFORMS } from '../platforms';
import css from './schedule.module.css';

export function TimeFields({ zone, value, update }: {
  zone: string; value: ScheduleWall; update: (value: ScheduleWall) => void;
}) {
  const { day, time, offset } = value;
  const choices = offsets(zone, day, time);
  return <div className={css.times}>
    <label>日期<input type="date" value={day ?? ''} onChange={e =>
      update(wallValue(zone, e.target.value || null, e.target.value ? time : null))} /></label>
    <label>时间<input type="time" value={time ?? ''} disabled={!day}
      onChange={e => update(wallValue(zone, day, e.target.value || null))} /></label>
    {time && choices.length === 0 && <span role="alert">当地没有这个时刻，请换一个时间。</span>}
    {time && choices.length === 1 && <small>{offsetLabel(choices[0]!)}</small>}
    {time && choices.length > 1 && <label>重复时刻<select value={offset ?? ''}
      onChange={e => update({ day, time, offset: e.target.value ? Number(e.target.value) : null })}>
      <option value="">请选择时差</option>
      {choices.map((n, i) => <option key={n} value={n}>{i ? '第二次' : '第一次'} {time}（{offsetLabel(n)}）</option>)}
    </select></label>}
  </div>;
}

const labels = {
  position: '定位或账号已变更', final: '平台稿未定稿', script: '缺可用脚本', copy: '缺可用文案', title: '缺标题',
  video: '缺可用成片', slides: '请核对图片、顺序和权限', time: '时间未定', past: '时间已过', basis: '需重新确认依据',
  draft: '同账号同一时刻已有另一份草案，可先保存，之后需错开',
  snapshot: '同账号同一时刻已有确认记录，可先保存，之后需错开',
  unknown: '旧连接归属待核', job: '同账号同一时刻已有发布任务，可先保存，之后需错开',
};
export function Notices({ row, editing = false }: { row: ScheduleRow; editing?: boolean }) {
  const issues = editing ? row.missing.filter(k => !['past','time','basis','title'].includes(k)) : [...row.missing, ...row.conflicts];
  if (editing && !issues.length) return <small>预览时核对时间和冲突</small>;
  return <span className={css.hint} data-ready={!row.locked && !issues.length}>
    {row.locked ? '已有发布或待核任务，暂时锁定' : issues.length ? issues.map(key => labels[key]).join(' · ') : '准备就绪'}
  </span>;
}

const fields = ['title', 'description'] as const;
const fieldName = { title: '标题', description: '简介' };

export function CopyFields({ row, value, update }: {
  row: ScheduleRow; value: ScheduleChange; update: (next: ScheduleChange) => void;
}) {
  const source = row.stale && !value.adopt ? row.oldSource : row.source;
  function set(key: typeof fields[number], input: string | null | undefined) {
    const overrides = { ...value.overrides };
    if (input === undefined || (input !== null && input === source[key])) delete overrides[key];
    else overrides[key] = input;
    update({ ...value, overrides });
  }
  return <div className={css.copy}>{fields.map(key => {
    const text = value.overrides[key];
    return <div key={key}>
      <label>{fieldName[key]} · {text === undefined ? '沿用平台稿' : text === null ? '已清空' : '手填'}
        <textarea rows={key === 'title' ? 1 : 3} maxLength={key === 'title' ? 160 : 5000}
          placeholder={text === undefined ? '平台稿暂无内容' : '已清空'} value={text === undefined ? source[key] ?? '' : text ?? ''}
          onBlur={e => {
            if (e.target.value && e.target.value.replace(/^ +| +$/g, '') === source[key]) set(key, undefined);
          }}
          onChange={e => set(key, e.target.value || null)} />
      </label>
      <button type="button" onClick={() => set(key, null)}>清空{fieldName[key]}</button>
      <button type="button" onClick={() => set(key, undefined)}>重置{fieldName[key]}</button>
    </div>;
  })}</div>;
}

export const stamp = (s: ScheduleWall | null) => s ? [s.day ?? '未选日期', s.time ?? '未选时间',
  s.offset !== null ? offsetLabel(s.offset) : ''].join(' ') : '放弃草案';

export function ReviewRow({ row }: { row: ScheduleRow }) {
  return <section className={css.card}>
    <strong>{PLATFORMS[row.platform].name}</strong>
    {!row.selected ? <p>未选，保持原样{row.locked ? ' · 已有发布或待核任务' : ''}</p> : <>
      <p>{row.active ? stamp(row.oldSchedule) : '未准备'} → {stamp(row.schedule)}</p>
      {row.active && <p>原文案 · {fields.map(key => row.oldOverrides[key] === null ? '已清空'
        : row.oldOverrides[key] ?? row.oldSource[key] ?? '暂无').join(' ／ ')}</p>}
      {row.schedule && <>
        {fields.map(key => <p key={key}>{fieldName[key]} · {row.overrides[key] === undefined
          ? '沿用平台稿　' + (row.source[key] || '暂无') : row.overrides[key] === null ? '明确清空' : '手填　' + row.overrides[key]}</p>)}
        <Notices row={row} />
      </>}
    </>}
  </section>;
}
