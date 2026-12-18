/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { fieldMeta, type StepInformation } from '@/components/opc/capture-state';

export function draftReadFailure(code?: string) {
  if (code === 'NOT_FOUND') return '找不到这份定位，它可能已被删除。';
  if (code === 'UNAUTHORIZED') return '请重新登录后再查看这份定位。';
  if (code === 'FORBIDDEN') return '当前账号没有查看这份定位的权限。';
  return null;
}
export const RETRY_DRAFT = '暂时无法更新定位，请稍后重试。';

/** Announce only the change actually read back from the server. Protected fields still require adoption. */
export function copyUpdate(before: Record<string, StepInformation> | undefined, after: Record<string, StepInformation>) {
  for (const [id, step] of Object.entries(after ?? {})) {
    for (const key of ['profile_kit', 'positioning']) {
      const pending = fieldMeta(step, key).suggestion?.value;
      if (pending?.includes('定稿】') && pending !== fieldMeta(before?.[id], key).suggestion?.value)
        return '定稿原文已列在定位清单的待确认更新中，请核对后采用。';
      const value = step.values?.[key]?.value;
      if (value?.includes('定稿】') && value !== before?.[id]?.values?.[key]?.value)
        return '定位清单已更新定稿原文，请核对后确认。';
    }
  }
  return null;
}
