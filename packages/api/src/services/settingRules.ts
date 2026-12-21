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
  validateSignupGiftSetting(setting, ctx);
  validateVoiceExamplesSetting(setting, ctx);
}
