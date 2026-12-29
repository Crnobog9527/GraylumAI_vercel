/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useState } from 'react';
import type { PlanCalendar, PlanChange, PlanFields } from '@repo/api/src/shared/growth';
import { displayDate } from '../display-date';
import { PLATFORMS } from '../platforms';
import { activeGoal, editable, fields, move, title, type Row } from './plan-proposal';
import s from './plan-review.module.css';

export function PlanEditor({ base, row, preview, cancel, queued }: {
  queued: PlanChange[]; base: PlanCalendar; row?: Row; preview: (changes: PlanChange[]) => void; cancel: () => void;
}) {
  const today = base.today;
  const occupancy = new Map(base.days.map(day => [day.day, day.commitments]));
  for (const change of queued) {
    const old = base.slots.find(item => item.slotId === change.slotId);
    if (old && (old.state === 'open' || old.state === 'taken')) {
      occupancy.set(old.plannedOn, (occupancy.get(old.plannedOn) ?? 1) - 1);
    }
    const next = 'slot' in change ? change.slot.plannedOn : change.op === 'reopen' ? old?.plannedOn : null;
    if (next) occupancy.set(next, (occupancy.get(next) ?? 0) + 1);
  }
  const days = base.days.map(d => ({ ...d, commitments: occupancy.get(d.day) ?? 0 }))
    .filter(d => d.day >= today || d.day === row?.plannedOn);
  const goals = base.goals.filter(g => activeGoal(g) || row?.platforms.includes(g.platform));
  const [draft, set] = useState<PlanFields>(() => row ? fields(row) : {
    title: null, direction: null, reminderEnabled: true, platforms: goals.slice(0, 1).map(g => g.platform),
    plannedOn: (days.find(d => !d.commitments) ?? days[0]).day,
  });
  const [initial] = useState(draft);
  const [swap, choose] = useState('');
  const other = base.slots.find(r => r.slotId === swap);
  const taken = row?.state === 'taken';
  const swaps = row && editable(row) && row.plannedOn >= today ? base.slots.filter(r =>
    editable(r) && !queued.some(c => c.slotId === r.slotId) && r.plannedOn >= today && r.plannedOn !== row.plannedOn) : [];
  const tooLong = Array.from(draft.title ?? '').length > 200 || Array.from(draft.direction ?? '').length > 80;
  const valid = draft.platforms.length && !tooLong && (row || draft.title?.trim());
  const unchanged = row && JSON.stringify(fields(row)) === JSON.stringify(draft);
  function next() {
    if (row && other) return preview([move(row, other.plannedOn), move(other, row.plannedOn)]);
    const slot = taken ? draft : { ...draft, title: draft.title?.trim() || null, direction: draft.direction?.trim() || null };
    preview([row ? { op: 'edit', slotId: row.slotId, revision: row.revision, slot }
      : { op: 'add', slotId: crypto.randomUUID(), revision: 0, slot }]);
  }
  return <div className={s.editor} data-editing={!!swap || JSON.stringify(initial) !== JSON.stringify(draft)}>
    <h3>{taken ? '修改提醒' : row ? '调整计划' : '新增选题'}</h3>
    {taken && row && <p>「{title(row)}」已接手。改提醒不影响作品和发布时间。</p>}
    {!!swaps.length && row && <label>互换日期
      <select value={swap} onChange={e => choose(e.target.value)} disabled={!unchanged}>
        <option value="">不互换</option>
        {swaps.map(r => <option key={r.slotId} value={r.slotId}>{displayDate(r.plannedOn)} · {title(r)}</option>)}
      </select>
    </label>}
    {!!swaps.length && !unchanged && <small>互换只交换日期。请先保存其他修改，或恢复原内容再互换。</small>}
    {other && row ? <p>「{title(row)}」和「{title(other)}」只交换日期，各自的试验保持不变。</p> : <>
      {!taken && <>
        <label>题目 <small>{Array.from(draft.title ?? '').length} / 200</small>
          <textarea rows={2} value={draft.title ?? ''} onChange={e => set({ ...draft, title: e.target.value })} />
        </label>
        <label>方向 <small>{Array.from(draft.direction ?? '').length} / 80</small>
          <input value={draft.direction ?? ''} onChange={e => set({ ...draft, direction: e.target.value })} />
        </label>
        {tooLong && <small role="alert">题目最多 200 字，方向最多 80 字。</small>}
        <div className={s.line}>平台
          {goals.map(({ platform }) => <label key={platform}>
            <input type="checkbox" checked={draft.platforms.includes(platform)}
              onChange={e => set({ ...draft, platforms: e.target.checked ? [...draft.platforms, platform].sort()
                : draft.platforms.filter(p => p !== platform) })} /> {PLATFORMS[platform].name}
          </label>)}
        </div>
        {!draft.platforms.length && <small>至少保留一个平台。</small>}
      </>}
      <label>{taken ? '提醒日' : '计划日'}
        <select value={draft.plannedOn} onChange={e => set({ ...draft, plannedOn: e.target.value })}>
          {days.map(d => <option key={d.day} value={d.day}>{displayDate(d.day)} · {d.commitments ? '已有 ' + d.commitments + ' 条' : '空位'}</option>)}
        </select>
      </label>
      <label><input type="checkbox" checked={draft.reminderEnabled}
        onChange={e => set({ ...draft, reminderEnabled: e.target.checked })} /> 当天提醒我</label>
      <small>关闭提醒仍会保留这条计划。</small>
    </>}
    <footer><button onClick={cancel}>取消</button>
      {row && !taken && !swap && unchanged && <button onClick={() => preview([{ op: 'skip', slotId: row.slotId, revision: row.revision }])}>跳过这条</button>}
      <button className={s.primary} disabled={!other && (!valid || unchanged)} onClick={next}>预览调整</button>
    </footer>
  </div>;
}
