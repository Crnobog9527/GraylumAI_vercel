/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { addDays, slotsSaveInput, STAGE_DAYS, type GrowthSummary, type GrowthPlatform } from '@repo/api/src/shared/growth';
import { deliveryRows, planSlots, slotName, type Slot } from '../delivery/plan';

export type Request = ReturnType<typeof slotsSaveInput.parse>;
type Fields = Pick<Slot, 'plannedOn' | 'platforms' | 'direction' | 'title'>;
type Change = { op: 'edit' | 'add'; slotId: string; slot: Fields };

export function shortName(slot: Slot) {
  const chars = Array.from(slotName(slot));
  return chars.length > 20 ? chars.slice(0, 20).join('') + '…' : chars.join('');
}

export function skipReason(facts: GrowthSummary, slot: Slot) {
  if (slot.state !== 'open' || slot.workItemId) {
    const results = deliveryRows(facts, slot, 'all').map(row => row.status);
    if (results.includes('结果待核')) return '结果待核';
    if (results.includes('已发布')) return '已发布';
    if (results.includes('模拟成功')) return '已模拟发布';
    return '作品已接手';
  }
  if (facts.tries.some(t => t.targetSlotId === slot.id && t.state === 'accepted')) return '已安排试验';
  // The summary orders accepted tries first but returns at most 100 across the entire brand.
  if (facts.tries.length >= 100 && facts.tries.every(t => t.state === 'accepted')) return '试验未读全';
  return '';
}

export function remaining(facts: GrowthSummary) {
  const { stage, today } = facts;
  // A confirmed follow-up stage may deliberately start without a plan.
  if (!stage || (!stage.planRevision && !(facts.positionAvailable && stage.number > 1))) return [];
  return Array.from({ length: STAGE_DAYS }, (_, i) => addDays(stage.startsOn, i)).filter(day => day >= today);
}

export function vacancies(facts: GrowthSummary, platforms: GrowthPlatform[], changes: Change[] = []) {
  const kept = planSlots(facts, 'all').filter(row => !changes.some(c => c.slotId === row.id));
  const occupied = [...kept, ...changes.map(c => c.slot)]
    .filter(row => row.platforms.some(p => platforms.includes(p))).map(row => row.plannedOn);
  return remaining(facts).filter(day => !occupied.includes(day));
}

export function swaps(facts: GrowthSummary, slots: Slot[], slot: Slot) {
  if (slot.plannedOn < facts.today || skipReason(facts, slot)) return [];
  return slots.filter(other => other.plannedOn !== slot.plannedOn && other.plannedOn >= facts.today && !skipReason(facts, other)
    && !slots.some(row => row !== slot && row !== other && (
      (row.plannedOn === other.plannedOn && row.platforms.some(p => slot.platforms.includes(p))) ||
      (row.plannedOn === slot.plannedOn && row.platforms.some(p => other.platforms.includes(p))))));
}

function move({ id, platforms, direction, title }: Slot, plannedOn: string): Change {
  return { op: 'edit', slotId: id, slot: { platforms, direction, title, plannedOn } };
}

export function edits(id: string, fields: Fields, other?: Slot, original?: Slot): Change[] {
  if (!original) return [{ op: 'add', slotId: id, slot: fields }];
  if (other) return [move(original, other.plannedOn), move(other, original.plannedOn)];
  return [{ op: 'edit', slotId: original.id, slot: { ...fields, platforms: original.platforms, direction: original.direction } }];
}

// Taking a slot or accepting a trial may not advance planRevision. Check both again before writing.
export function conflict(base: GrowthSummary, latest: GrowthSummary, changes: Change[]) {
  const stage = latest.stage;
  if (base.businessId !== latest.businessId || !stage || stage.id !== base.stage?.id ||
      stage.revision !== base.stage.revision || stage.planRevision !== base.stage.planRevision)
    return '计划或目标已更新，请核对最新安排。';
  if (latest.today !== base.today) return '日期已变化，请重新选择提醒日。';
  if (latest.slots.length + changes.filter(c => c.op === 'add').length > 200) return '本阶段已满 200 条。';
  for (const change of changes) {
    if (!remaining(latest).includes(change.slot.plannedOn)) return '请选择本阶段内、今天或之后的日期。';
    if (change.op === 'add') continue;
    const row = latest.slots.find(s => s.id === change.slotId);
    const old = base.slots.find(s => s.id === change.slotId);
    if (!row || !old || row.revision !== old.revision || skipReason(latest, row))
      return (old ? '「' + shortName(old) + '」' : '这条计划') + '已变化、已被接手或有试验，请核对最新安排。';
  }
  return '';
}

export function matches(latest: GrowthSummary, request: Request) {
  return latest.stage?.id === request.stageId && latest.stage.planRevision > request.expectedPlanRevision &&
    request.changes.every(change => {
      const row = latest.slots.find(s => s.id === change.slotId);
      if (!row || !('slot' in change)) return false;
      const { plannedOn, title, direction, platforms } = change.slot;
      return row.plannedOn === plannedOn && row.title === title && row.direction === direction &&
        row.platforms.length === platforms.length && platforms.every(p => row.platforms.includes(p));
    });
}
