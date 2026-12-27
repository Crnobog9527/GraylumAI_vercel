/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { GROWTH_ERRORS } from '@repo/api/src/shared/growth';

function refusal(error: unknown, publishing: boolean | 'adopt') {
  const code = error instanceof Error ? error.message : '';
  if (code === 'PLAN_CHANGED') return '计划已变化，请重新选择下一条。';
  if (code === 'GROWTH_UNAVAILABLE' || !GROWTH_ERRORS.some(value => value === code)) {
    const status = (error as { data?: { code?: string } } | null)?.data?.code;
    if (status === 'UNAUTHORIZED') return '请重新登录。';
    if (status === 'FORBIDDEN') return '当前账号没有操作权限。';
    if (status === 'BAD_REQUEST') return '提交的内容有误，请重新核对。';
    return null;
  }
  switch (code) {
    case 'GROWTH_MEMBERSHIP_REQUIRED': return '订阅后才能继续操作。';
    case 'GROWTH_OFF': return '当前环境未开放这项操作。';
    case 'GROWTH_VERSION_CONFLICT':
      if (publishing === 'adopt') return '下一条的安排有变化，请重新预览。';
      return publishing ? '稿件有新版本，请重新预览。' : '记录已更新，请重新核对。';
    case 'GROWTH_TARGET_PUBLISHED': return '作品已有发布记录，请核对发布状态。';
    case 'GROWTH_TARGET_TAKEN': return '这条安排已有建议，请重新选择下一条。';
    case 'GROWTH_PLATFORM_MISMATCH': return '作品与计划平台不匹配，请核对。';
    case 'GROWTH_TRY_CLOSED': return '这条建议已结束，无法再修改。';
    case 'GROWTH_WORK_DELETED':
    case 'GROWTH_NOT_FOUND': return '记录已不存在或无权访问。';
    default: return '当前记录不支持这次操作，请重新核对计划。';
  }
}

export type Outcome = { state: 'uncertain' | 'confirmed' } | { state: 'refused'; message: string };

/** A refresh failure never changes a definitive write response into permission to replay it. */
export async function checkedWrite(
  write: () => Promise<unknown>, refresh: () => Promise<unknown>, publishing: boolean | 'adopt' = false,
): Promise<Outcome> {
  let outcome: Outcome = { state: 'confirmed' };
  try {
    await write();
  } catch (error) {
    const message = refusal(error, publishing);
    outcome = message ? { state: 'refused', message } : { state: 'uncertain' };
  }
  await refresh().catch(() => {});
  return outcome;
}
