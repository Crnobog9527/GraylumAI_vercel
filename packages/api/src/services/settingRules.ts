/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { z } from 'zod';
import { validateSignupGiftSetting } from './signupGuard/settings';
import { validateVoiceExamplesSetting } from './voice/setting';

/** The per-key value rules of a system setting write that live outside the settings router (it is at its size limit). */
export function validateSettingRules(setting: { key: string; value: unknown }, ctx: z.RefinementCtx) {
  // Keep paid dispatch unavailable even to generic single/bulk setting writes during the mock phase.
  if (setting.key === 'avatar_video_enabled' && setting.value !== false) {
    ctx.addIssue({ code: 'custom', path: ['value'], message: '数字分身目前只支持模拟体验，真实生成暂未开放' });
  }
  if (setting.key === 'avatar_video_daily_limit' &&
      (typeof setting.value !== 'number' || !Number.isSafeInteger(setting.value) || setting.value < 0)) {
    ctx.addIssue({ code: 'custom', path: ['value'], message: '每日生成次数须为非负整数' });
  }
  validateSignupGiftSetting(setting, ctx);
  validateVoiceExamplesSetting(setting, ctx);
}
