/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { GrantPage, MediaEdit } from '@repo/api/src/shared/libraryGrants';
import type { AttemptPage, BasisDetail, BasisDetailKey, CanvasCommand, CanvasData, CanvasResult, PlatformHistory,
  PlatformHistoryKey, StartPreview, TargetReceipt, WorkBasisCommand, WorkStart } from '@repo/api/src/shared/growth';

export type Outcome = 'published' | 'failed' | 'unknown' | 'cancelled';
export type Platform = CanvasData['primary'];
export type Form = CanvasData['form'];
export type Detail = CanvasData['details'][number];
export type Target = CanvasData['view']['targets'][number];
export type Asset = Detail['media'][number]['asset'] & {
  label?: string;
  grant?: { id:string; version:number; revision:number; name:string; destination:string };
};
export type TextFields = { title: string; description: string; body: string };
export type Field = keyof TextFields;
export const labels = { title: '标题', description: '简介', body: '正文' };
export const fields: Field[] = ['title', 'description', 'body'];
export const formats = { video: '视频', image_text: '图文', article: '文字' };
export const modes = { follow: '沿用品牌', adapt: '适配平台', independent: '独立定位' };
export const forms: Record<Platform, Form[]> = {
  youtube: ['video'], tiktok: ['video'], instagram: ['image_text', 'video'], x: ['article', 'image_text', 'video'],
};

type WorkKey = Pick<CanvasData, 'businessId' | 'workItemId'>;
export type CanvasIO = {
  media?: {
    preview: (documentId:string, video:boolean)=>Promise<{url:string} | {jpeg:string}>;
    page: (input:WorkKey & {targetId:string;afterId?:string})=>Promise<GrantPage>;
    save: (input:MediaEdit,retry:boolean)=>Promise<{versionId:string;revision:number}>;
  };
  load: (key: WorkKey) => Promise<CanvasData>;
  refreshDay?: () => void;
  change: (command: CanvasCommand) => Promise<CanvasResult>;
  history: (input: PlatformHistoryKey) => Promise<PlatformHistory>;
  compare: (input: BasisDetailKey) => Promise<BasisDetail>;
  save: (input: WorkBasisCommand) => Promise<unknown>;
  receipt: (input: WorkKey & { publicationId: string }) => Promise<TargetReceipt>;
  attempts: (input: WorkKey & { prior: string }) => Promise<AttemptPage>;
  resolve: (input: WorkKey & { publicationId: string; revision: number; requestId: string; event: Outcome }) => Promise<unknown>;
  cancel: (input: WorkKey & { publicationId: string; revision: number; requestId: string }) => Promise<unknown>;
  preview: (input: WorkStart) => Promise<StartPreview>;
  create: (input: { work: WorkStart; requestId: string; previewHash: string }) => Promise<{ workItemId: string }>;
};
export function keyOf({ businessId, workItemId }: CanvasData) {
  return { businessId, workItemId };
}
export function command(data: CanvasData) {
  return { ...keyOf(data), manifestRevision: data.view.manifestRevision, requestId: crypto.randomUUID() };
}
export function ref({ targetId, targetRevision, selectedId }: Detail) {
  return { targetId, targetRevision, selectedId };
}
export type Execute = (input: CanvasCommand, message: string) => void;

// A preview and its write use the same immutable input. An unchecked field means keep.
export function exclusion(data: CanvasData, i: number, field: Field) {
  const { shared } = data;
  const t = data.view.targets[i];
  const d = data.details[i];
  const v = d.content;
  if (!shared) return '共用稿待核对';
  if (t.reason) return '此版本已锁定';
  if (t.state === 'position') return '先核对定位';
  if (t.state === 'unavailable') return '先核对来源或素材';
  if (d.final) return '请另起草稿';
  if (!v && t.form === 'video') return '先生成本平台脚本';
  if (v?.manual.includes(field)) return '保留手改';
  if (shared[field] === null) return '共用稿暂无此项';
  if (field === 'body' && (t.form === 'video') !== (data.form === 'video')) return '脚本和正文形式不同';
  if (field === 'body' && v?.assets.length) return '先移除旧素材';
  if (v?.[field] === shared[field] && !v.outdated.includes(field)) return '内容相同';
  return '';
}

export function syncRows(data: CanvasData, selected: Record<string, Field[]>) {
  return data.details.flatMap((d, i) => {
    const t = data.view.targets[i];
    if (!data.shared || t.reason || t.state === 'position' || t.state === 'unavailable' || d.final ||
      !Object.hasOwn(selected, d.targetId)) return [];
    const apply = selected[d.targetId].filter(f => !exclusion(data, i, f));
    if (!d.content && !apply.includes('body')) return [];
    if (!apply.length && !d.content?.outdated.length) return [];
    return [{ ...ref(d), fields: apply, keep: fields.filter(f => !apply.includes(f)) }];
  });
}

export function editPatch(values: Partial<TextFields>, original?: Partial<Record<Field, string | null>> | null) {
  const result: Partial<TextFields> = {};
  for (const f of fields) {
    const next = values[f]?.trim();
    if (next !== undefined && next !== (original?.[f] ?? '')) result[f] = next;
  }
  return result;
}
