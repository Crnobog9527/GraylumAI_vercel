/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { CAPTURE_VALUE_LIMIT, readCaptureOutput, type CapturePatch } from '../../shared/conversationCapture';
import { joinReportBody, parseReportBody, REPORT_DATA_FENCE, splitReportBody } from '../../shared/reportData';
import type { CaptureState } from '../opc/captureContext';

const labels = { bio: '简介', name: '名称', statement: '一句话定位' } as const;
type Key = keyof typeof labels;
type Copy = Partial<Record<Key, string>>;
const keys = Object.keys(labels) as Key[];
const field = (key: Key) => key === 'statement' ? 'positioning' : 'profile_kit';
const tag = (key: Key, value: string) => '【' + labels[key] + '定稿】' + value + '【完】';
const marked = /【(简介|名称|一句话定位)定稿】([\s\S]+?)【完】/g;

function saved(text: string) {
  const copy: Copy = {};
  for (const match of text.matchAll(marked)) {
    const key = keys.find(k => labels[k] === match[1]);
    if (key && match[2]?.trim()) copy[key] = match[2].trim();
  }
  return copy;
}

// The organizer identifies explicit decisions, not the host. Only copy unambiguous spans of the actual user message.
function decisions(output: unknown, words: string) {
  const spans = (output as { finalCopy?: unknown } | null)?.finalCopy;
  const found: Copy = {};
  if (!Array.isArray(spans)) return found;
  for (const span of spans.slice(0, 3)) {
    const { key, start, end } = span ?? {};
    if (!keys.includes(key) || typeof start !== 'string' || typeof end !== 'string' || !start.trim() || !end.trim()) continue;
    const first = words.indexOf(start), last = words.indexOf(end, first);
    if (first < 0 || last < first || first !== words.lastIndexOf(start) || last !== words.lastIndexOf(end)) continue;
    const value = words.slice(first, last + end.length).trim();
    if (!value.includes(start.trim()) || /【(?:简介定稿|名称定稿|一句话定位定稿|完)】/.test(value)) continue;
    found[key as Key] = value;
  }
  return found;
}

export function withConfirmedCopy(output: unknown, words: string, information: Record<string, CaptureState>, warn?: (message: string) => void) {
  const chosen = decisions(output, words);
  const parsed = readCaptureOutput(JSON.stringify(output), information);
  if (!parsed) return output;
  const spans = (output as { finalCopy?: unknown }).finalCopy;
  const requested = new Set<Key>(Array.isArray(spans) ? spans.map(s => s?.key).filter(k => keys.includes(k)) : []);
  const patches = parsed.patches;
  const edits: CapturePatch[] = [];
  const protectedFields = new Set<string>();
  for (const [stepId, step] of Object.entries(information)) {
    for (const fieldId of ['positioning', 'profile_kit']) {
      if (!step.schema.some(f => f.id === fieldId)) continue;
      const old = step.meta?.[fieldId]?.pendingSuggestion?.value ?? step.values?.[fieldId]?.value;
      const prior = typeof old === 'string' ? old : '';
      const copy = saved(prior);
      const updates = keys.filter(k => field(k) === fieldId && chosen[k]);
      const patch = patches.find(p => p.stepId === stepId && p.fieldId === fieldId);
      const targets = keys.filter(k => field(k) === fieldId && requested.has(k));
      if (!targets.length && !Object.keys(copy).length && !patch?.value.includes('定稿】')) continue;
      protectedFields.add(stepId + '/' + fieldId);
      if (targets.length !== updates.length) {
        warn?.('没能准确匹配你给的定稿，原清单未替换。请在定位清单中核对原文后再确认。');
        continue;
      }
      if (!updates.length && (!patch || !Object.keys(copy).length)) continue;
      for (const k of updates) copy[k] = chosen[k];
      const exact = keys.flatMap(k => copy[k] ? [tag(k, copy[k]!)] : []).join('\n');
      const rest = (patch?.value ?? prior).replace(marked, '').trim();
      const value = rest ? exact + '\n' + rest : exact;
      if (Array.from(value).length > CAPTURE_VALUE_LIMIT) {
        warn?.('定稿和其他内容合计超出清单每项 400 字的限制，原清单未替换。请精简后再确认。');
        continue;
      }
      if (value === prior) continue;
      edits.push(patch && !updates.length ? { ...patch, value } :
        { stepId, fieldId, value, status: 'provisional', nature: 'decision', basis: 'user_statement' });
    }
  }
  if (!protectedFields.size) return output;
  const keep = (p: {stepId: string; fieldId: string}) => !protectedFields.has(p.stepId + '/' + p.fieldId);
  return { inputKind: parsed.inputKind, notes: (output as { notes: unknown[] }).notes,
    patches: [...edits, ...patches.filter(keep)].slice(0, 12), withdrawals: parsed.withdrawals };
}

// Only the confirmed snapshot used by report admission, never live chat history. Keep the model's other strategy fields.
export function applyConfirmedCopy(body: string, facts: string) {
  if (!facts.includes('定稿】')) return { body, complete: true };
  const copy = saved((JSON.parse(facts) as {body: string}[]).map(s => s.body).join('\n'));
  const { text, block, pending } = splitReportBody(body);
  if (pending) return { body, complete: false };
  if (!Object.keys(copy).length) return { body, complete: true };
  const rows = (block?.split('\n').slice(1, -1) ?? []).filter(line => {
    try {
      const row = JSON.parse(line);
      return !(row?.v === 1 && ((row.field === 'accountKit' && (copy.bio || copy.name)) || (row.field === 'positioning' && copy.statement)));
    } catch { return true; }
  });
  const data = parseReportBody(body).data?.data;
  if (copy.bio || copy.name) {
    const kit = data?.accountKit ?? { name: '待确认', bio: '待确认', avatar: '待确认', handle: '待确认', naming: '待确认',
      rejected: [], hook: '待确认', boundary: '待确认' };
    rows.push(JSON.stringify({ v: 1, field: 'accountKit', value: { ...kit, name: copy.name ?? kit.name, bio: copy.bio ?? kit.bio } }));
  }
  if (copy.statement) rows.push(JSON.stringify({ v: 1, field: 'positioning', value: { value: '待确认', verdict: '待确认',
    differentiators: [], notClaims: [], ...data?.positioning, statement: copy.statement } }));
  const result = joinReportBody(text, [REPORT_DATA_FENCE, ...rows, '```'].join('\n'));
  const checked = parseReportBody(result).data?.data;
  const complete = keys.every(k => !copy[k] || copy[k] === (k === 'statement' ? checked?.positioning?.statement : checked?.accountKit?.[k]));
  return { body: result, complete };
}
