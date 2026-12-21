/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// A research tool asked for a platform that is listed but not open yet (Owner 2026-12-11 "小红书上线先不开",
// shared/platformAvailability.ts): one free, explicit answer the model can pass on, instead of an error it would retry.
import { PLATFORM_COMING_SOON, platformComingSoon } from '../../../shared/platformAvailability';
import { toolEnvelope } from './envelope';

export const COMING_SOON_MESSAGE = '小红书对标即将支持，这次没有查询，没收查询费。对话费用另计。';
export const COMING_SOON_NEXT_STEP = '如实告诉用户“小红书对标即将支持”，这次没有查询、没收查询费，对话费用另计，不要说整轮免费；不要再用小红书重试，'
  + '可以建议改用其他平台（例如抖音）继续。';

/** The platforms a research tool's arguments name: `platform`, `platforms` and `accounts[].platform`. */
function platformsIn(args: unknown): string[] {
  if (!args || typeof args !== 'object') return [];
  const value = args as { platform?: unknown; platforms?: unknown; accounts?: unknown };
  const accounts = Array.isArray(value.accounts) ? value.accounts.map(item => (item as { platform?: unknown } | null)?.platform) : [];
  return [value.platform, ...(Array.isArray(value.platforms) ? value.platforms : []), ...accounts]
    .filter((platform): platform is string => typeof platform === 'string');
}

/** The tool result when the arguments name a platform that is not open yet; null otherwise. Nothing is sent or charged. */
export function comingSoonResult(args: unknown): string | null {
  if (!platformsIn(args).some(platformComingSoon)) return null;
  return toolEnvelope({ status: 'not_supported', reason: PLATFORM_COMING_SOON, message: COMING_SOON_MESSAGE,
    nextStep: COMING_SOON_NEXT_STEP });
}
