/*
 * Copyright (c) 2026 Grayscale Luminary LLC.
 * All rights reserved.
 * This code is proprietary and confidential.
 */

export type PaymentChannel = 'stripe' | 'waffo';
export type PaymentChannelSetting = { channel: PaymentChannel; version: number };
export const PAYMENT_CHANNEL_OPTIONS: ReadonlyArray<{ channel: PaymentChannel; label: string; note: string }> = [
  { channel: 'stripe', label: 'Stripe', note: '备用渠道' },
  { channel: 'waffo', label: 'Waffo', note: '主渠道，测试站支持银行卡续费' },
];

/** The absence of the new field is the migration-compatible Stripe default. Invalid reads never become defaults. */
export function readPaymentChannelSetting(value: unknown): PaymentChannelSetting | null {
  if (!value || typeof value !== 'object') return null;
  const { newPurchaseChannel, version, card } = value as {
    newPurchaseChannel?: unknown; version?: unknown; card?: { enabled?: unknown };
  };
  if (newPurchaseChannel !== undefined && newPurchaseChannel !== 'stripe' && newPurchaseChannel !== 'waffo') return null;
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1 || typeof card?.enabled !== 'boolean') return null;
  return { channel: newPurchaseChannel ?? 'stripe', version };
}

/** A version claim is never silently upgraded after a conflict. */
export function buildPaymentChannelSave(current: PaymentChannelSetting, channel: PaymentChannel) {
  return { expectedVersion: current.version, channel };
}

export type SaveErrorKind = 'conflict' | 'failed';

export function classifyPaymentChannelSaveError(error: { data?: { code?: string } | null } | null | undefined): SaveErrorKind {
  const code = error?.data?.code;
  if (code === 'CONFLICT') return 'conflict';
  return 'failed';
}

export const PAYMENT_CHANNEL_SAVE_ERROR_TEXT: Record<SaveErrorKind, string> = {
  conflict: '这个设置刚被其他人改过，你这次没有保存成功。请先点“重新读取”看最新的选择，再决定是否重新保存。',
  // A lost response may hide a committed save, so the outcome is unknown until the authoritative value is reread.
  failed: '没能确认这次保存是否生效。请先点“重新读取”查看当前实际设置，再决定是否重新保存。',
};
