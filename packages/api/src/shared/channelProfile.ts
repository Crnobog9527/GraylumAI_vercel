/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// Only public avatar CDNs. Do not load arbitrary supplier links, private hosts or URLs carrying credentials.
const hosts = ['yt3.ggpht.com', 'yt3.googleusercontent.com', 'ytimg.com', 'tiktokcdn.com', 'tiktokcdn-us.com',
  'tiktokcdn-eu.com', 'douyinpic.com', 'douyincdn.com', 'xhscdn.com', 'hdslb.com', 'pbs.twimg.com'];

export function channelAvatar(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 1024 || !URL.canParse(value)) return;
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.href.length > 1024) return;
  if (hosts.some(host => url.hostname === host || url.hostname.endsWith('.' + host))) return url.href;
}

/** Keep public profile copy, without separate contact fields or contact lines. */
export function channelBio(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  const clean = value.slice(0, 4096).split(/[\r\n]+/).filter(line =>
    !/(?:微信|手机号|邮箱|wechat|whatsapp|\S+@\S+\.\S+|(?:\d[ -]?){9})/i.test(line))
    .join(' ').replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim();
  return Array.from(clean).slice(0, 360).join('') || undefined;
}

export function channelProfile(fields: Record<string, unknown>) {
  const avatarUrl = channelAvatar(fields.avatarUrl);
  const bio = channelBio(fields.bio);
  return { ...(avatarUrl ? { avatarUrl } : {}), ...(bio ? { bio } : {}) };
}
