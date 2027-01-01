/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// UI-POLISH U1: one place that turns a work-library error code into a sentence a user can act on.
// The code itself is never shown. Callers keep their own branches and recovery logic.

export type OpcAction = 'topic' | 'draft' | 'finalize' | 'publication' | 'restore';

const refusals = new Set(['OPC_VERSION_CONFLICT', 'OPC_REQUEST_CONFLICT', 'OPC_DENIED', 'OPC_LIBRARY_INVALID',
  'OPC_CONTENT_DENIED', 'OPC_CONTENT_INVALID', 'OPC_CONTENT_SOURCE', 'OPC_CONTENT_BINDING']);

// A typed refusal belongs to this mutation. A proxy status or lost response alone says nothing about a commit.
export function workWriteRefusal(cause: unknown) {
  if (!(cause instanceof Error)) return;
  const data = (cause as { data?: { code?: string } }).data;
  if (cause.message === 'OPC_BUSINESS_ARCHIVED' || data?.code === 'FORBIDDEN') return 'OPC_DENIED';
  return refusals.has(cause.message) ? cause.message : undefined;
}

const FAILED: Record<OpcAction, string> = {
  topic: '这次没有保存成功',
  draft: '这次没有保存成功',
  finalize: '这次没有定稿成功',
  publication: '这次没有保存成功',
  restore: '这次没有恢复成功',
};

// What each screen really does after a version conflict differs, so each sentence is written out.
const CONFLICT: Record<OpcAction, string> = {
  topic: '这条选题刚被更新过，这次没有保存成功，请返回查看最新内容后重新修改。',
  draft: '这份稿件已经有更新的版本，这次没有保存成功，请先查看历史版本再保存。',
  finalize: '这份稿件刚被更新过，这次没有定稿成功。页面已更新到最新内容，请核对后再定稿。',
  publication: '发布安排刚被更新过，这次没有保存成功，请核对后再保存。',
  restore: '这项工作刚被更新过，这次没有恢复成功。列表已刷新，请核对后再恢复。',
};

const UNCONFIRMED: Record<OpcAction, string> = {
  topic: '还不确定有没有保存成功',
  draft: '还不确定有没有保存成功',
  finalize: '还不确定有没有定稿成功',
  publication: '还不确定发布安排有没有保存成功',
  restore: '还不确定有没有恢复成功',
};

/** A request that was definitely turned down. `kept` adds that the user's own edits are still on screen. */
export function opcRejectedCopy(code: string, action: OpcAction, options: { kept?: boolean } = {}): string {
  const failed = FAILED[action];
  const text = (() => {
    switch (code === 'OPC_CONTENT_BINDING' && action === 'topic' ? 'OPC_DENIED' : code) {
      case 'OPC_VERSION_CONFLICT':
        return CONFLICT[action];
      case 'OPC_REQUEST_CONFLICT':
        return `这次操作和上一次还没完成的操作冲突了，${failed}，请稍后再试。`;
      case 'OPC_DENIED':
      case 'OPC_CONTENT_DENIED':
        return `这项内容现在不能修改，${failed}，请刷新页面后再看。`;
      case 'OPC_LIBRARY_INVALID':
        return `提交的内容不符合要求，${failed}，请检查后再试一次。`;
      case 'OPC_CONTENT_INVALID':
        return `标题或正文是空的，或者太长了，${failed}，请检查后再试一次。`;
      case 'OPC_CONTENT_SOURCE':
      case 'OPC_CONTENT_BINDING':
        return `这份稿件依据的上一版内容已经变了或不可用，${failed}，请刷新页面后再看。`;
      default:
        return `${failed}，请稍后再试。`;
    }
  })();
  return options.kept ? `${text}你的编辑还在。` : text;
}

/** The result is unknown (for example the network dropped). `button` is the label the user clicks to check again. */
export function opcUnconfirmedCopy(action: OpcAction, button: string): string {
  return `${UNCONFIRMED[action]}。请点「${button}」再确认一次，不会重复提交。`;
}

/** Shown under the editor after a manual save went through. */
export function opcSavedCopy(version: number, status: string): string {
  return `已保存 v${version}${status === 'final' ? ' · 已定稿' : ' · 草稿'}`;
}

export const OPC_SAVED_HISTORY_STALE = '已经保存好了，但历史版本还没更新，请稍后重新打开这项工作查看。';
