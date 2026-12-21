/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// Profile links → (platform, canonical account) for benchmark authorization (plan §2.1 `user_message`).
// The host parses links itself and only trusts whole profile links, never substrings of the message.
import { withScheme } from '../../../shared/profileLinks';
import { accountPatternFor, YOUTUBE_HANDLE as accountPatternForHandle } from '../vendors/tikhub';
import type { SocialPlatform } from '../vendors/types';

export interface CanonicalAccount {
  platform: SocialPlatform;
  account: string;
}

/** Handles on these platforms are case-insensitive, so the lower-case form is the canonical one. */
export const CASE_INSENSITIVE: ReadonlySet<SocialPlatform> = new Set(['tiktok', 'x', 'instagram']);

/** First path segments that are site pages, not accounts. */
const X_RESERVED = new Set(['home', 'explore', 'i', 'search', 'settings', 'intent', 'share', 'hashtag',
  'messages', 'notifications', 'compose', 'login', 'logout', 'signup', 'tos', 'privacy', 'about', 'jobs', 'help',
  'download', 'account', 'lists', 'bookmarks', 'communities', 'premium', 'verified', 'business', 'en', 'rules', 'safety']);
const INSTAGRAM_RESERVED = new Set(['p', 'reel', 'reels', 'explore', 'stories', 'accounts', 'tv', 'direct', 'about',
  'legal', 'developer', 'web', 'emails', 'challenge', 'privacy', 'terms', 'directory', 'session', 'download', 'oauth']);

const hostIs = (host: string, ...domains: string[]) => domains.some(domain => host === domain || host === `www.${domain}`
  || host === `m.${domain}` || host === `mobile.${domain}`);

/**
 * Account candidate from one URL; null when it is not a recognised profile link. The path must be the
 * profile itself: a post, video or sub-page link (x.com/a/status/1, tiktok.com/@a/video/1) does not
 * confirm the account.
 */
function fromUrl(url: URL): { platform: SocialPlatform; raw: string } | null {
  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split('/').filter(Boolean).map(part => decodeURIComponent(part));
  const only = (length: number) => parts.length === length;
  if (hostIs(host, 'tiktok.com')) {
    return only(1) && parts[0].startsWith('@') ? { platform: 'tiktok', raw: parts[0].slice(1) } : null;
  }
  if (hostIs(host, 'x.com', 'twitter.com')) {
    return only(1) && !X_RESERVED.has(parts[0].toLowerCase()) ? { platform: 'x', raw: parts[0] } : null;
  }
  if (hostIs(host, 'instagram.com')) {
    return only(1) && !INSTAGRAM_RESERVED.has(parts[0].toLowerCase()) ? { platform: 'instagram', raw: parts[0] } : null;
  }
  if (hostIs(host, 'youtube.com')) return only(2) && parts[0] === 'channel' ? { platform: 'youtube', raw: parts[1] } : null;
  if (host === 'space.bilibili.com') return only(1) ? { platform: 'bilibili', raw: parts[0] } : null;
  if (hostIs(host, 'weibo.com', 'weibo.cn')) return only(2) && parts[0] === 'u' ? { platform: 'weibo', raw: parts[1] } : null;
  // PUBLISH-MONITOR PR-4: full profile links only; short share links (xhslink.com, v.douyin.com) would need a redirect
  // lookup and are not followed.
  if (hostIs(host, 'xiaohongshu.com')) {
    return only(3) && parts[0] === 'user' && parts[1] === 'profile' ? { platform: 'xiaohongshu', raw: parts[2] } : null;
  }
  if (hostIs(host, 'douyin.com', 'iesdouyin.com')) {
    if (only(2) && parts[0] === 'user') return { platform: 'douyin', raw: parts[1] };
    return only(3) && parts[0] === 'share' && parts[1] === 'user' ? { platform: 'douyin', raw: parts[2] } : null;
  }
  return null;
}

/**
 * Canonical identifier for an account the model names (bare id, `@handle`, or a profile link).
 * null when it cannot be a valid account on that platform.
 */
export function canonicalAccount(platform: SocialPlatform, value: string): string | null {
  const trimmed = value.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    const parsed = parseProfileLink(trimmed);
    return parsed?.platform === platform ? parsed.account : null;
  }
  return exactAccount(platform, CASE_INSENSITIVE.has(platform) && trimmed.startsWith('@') ? trimmed.slice(1) : trimmed);
}

/** Validates an identifier exactly as given (no `@` stripping); canonical form or null. */
function exactAccount(platform: SocialPlatform, value: string): string | null {
  if (!accountPatternFor(platform)?.test(value)) return null;
  return CASE_INSENSITIVE.has(platform) ? value.toLowerCase() : value;
}

/** One profile link → canonical account; null for non-profile links and unsupported formats. */
export function parseProfileLink(link: string): CanonicalAccount | null {
  let url: URL;
  try { url = new URL(link); } catch { return null; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  // Only the platform's normal origin counts: no credentials, no custom port.
  if (url.username || url.password || url.port) return null;
  let found: ReturnType<typeof fromUrl>;
  try { found = fromUrl(url); } catch { return null; }
  if (!found) return null;
  // The path segment must already be the bare account: `/@@alice` or X's `/@alice` is not a profile link.
  const account = exactAccount(found.platform, found.raw);
  return account === null ? null : { platform: found.platform, account };
}

/**
 * Every supported profile URL is printable ASCII, so a link ends at the first other character (spaces,
 * Chinese text and full-width punctuation such as ！？：”) or ASCII sentence punctuation.
 */
// A link must stand on its own: at the start of the message, after whitespace, an opening bracket or
// quote, or after non-ASCII text (Chinese words and punctuation). Anything else (`nothttps://`,
// `javascript:https://`, `?body=https://`, `data:text/plain,https://`) is part of another string.
const LINK = /(?<=^|[\s(\[<"'{]|[^\x00-\x7f])https?:\/\/[\x21-\x7e]+/gi;
const NOT_IN_LINK = /[<>"'()[\],;!?]/;
/** Sentence-ending dots or colons are not part of a link; no supported handle can end with them. */
const TRAILING = /[.:]+$/;

/** Links typed with only an ASCII comma between them ("…/a,https://…") are separate links (the benchmark card, 2026-12-07). */
const COMMA_JOINED = /,(?=https?:\/\/)/i;

/** Each link standing in a text, cut at its end, with the index in the text where it stopped. */
function standingLinks(text: string): { link: string; end: number }[] {
  return [...text.matchAll(LINK)].flatMap(match => {
    let start = match.index;
    return match[0].split(COMMA_JOINED).map(part => {
      const cut = part.search(NOT_IN_LINK);
      const link = cut === -1 ? part : part.slice(0, cut);
      const end = start + link.length;
      start += part.length + 1;
      return { link: link.replace(TRAILING, ''), end };
    });
  });
}

/** The links standing in a text, each cut at its end (adjacent Chinese text, ASCII punctuation, sentence dots). */
export function linksIn(text: string): string[] {
  return standingLinks(text).map(found => found.link);
}

/** A channel's own tabs: their link still names the channel. */
const YOUTUBE_TABS = new Set(['videos', 'featured', 'shorts', 'streams', 'about']);

/**
 * "@name" of a YouTube handle written as "@name" or as a channel link youtube.com/@name (lower case: handles ignore it);
 * null otherwise. Only the benchmark fetch accepts it: the host looks up its channel id before anything else.
 */
export function youtubeHandle(value: string): string | null {
  let handle = value.trim();
  const link = withScheme(handle);
  if (/^https?:\/\//i.test(link)) {
    try {
      const url = new URL(link);
      const parts = url.pathname.split('/').filter(Boolean).map(part => decodeURIComponent(part));
      if (!hostIs(url.hostname.toLowerCase(), 'youtube.com') || url.username || url.password || url.port) return null;
      if (parts.length < 1 || parts.length > 2 || (parts.length === 2 && !YOUTUBE_TABS.has(parts[1]!))) return null;
      handle = parts[0]!;
    } catch { return null; }
  }
  return accountPatternForHandle.test(handle) ? handle.toLowerCase() : null;
}

// A YouTube name may itself be Chinese, so a link ending in one is read past the ASCII cut. Chinese typed straight after a
// name is part of it unless it plainly starts a sentence: a shorter reading could be somebody else's channel.
// "%" belongs to the name too (raw and percent-encoded characters mixed): the whole of it is decoded and checked afterwards.
const NAME_GOES_ON = /^(?:(?![\x00-\x7f])[\p{L}\p{M}\p{N}·]|[A-Za-z0-9_.%-])+/u;
const PROSE_AFTER_ASCII = /^(?:这|那[个种类样位家]|和|跟|与|及|或|还有|里|吧|吗|呢|啊|呀|的(?:账号|频道|主页|号|内容|视频|风格))/;
const POINTING = /[这那][个种类位家].*$/u;
const HANDLE_LINK = /^https?:\/\/(?:(?:www|m|mobile)\.)?youtube\.com\/@[^/?#]*$/i;

function wholeHandleLink(text: string, { link, end }: { link: string; end: number }): string {
  const rest = text.slice(end);
  const more = HANDLE_LINK.test(link) && /^[^\x00-\x7f]/.test(rest) ? NAME_GOES_ON.exec(rest)?.[0] : undefined;
  if (!more || (!link.endsWith('@') && PROSE_AFTER_ASCII.test(more))) return link;
  const name = link + more;
  if (POINTING.test(name)) return name.replace(POINTING, '').replace(TRAILING, '');
  // What follows the name is still the link's path: a post or sub-page link does not name the channel.
  const path = /^\/[\x21-\x7e]*/.exec(rest.slice(more.length))?.[0].split(NOT_IN_LINK)[0] ?? '';
  return (name + path).replace(TRAILING, '');
}

/** The YouTube @handle channel links in a message, as accounts. */
export function youtubeHandlesIn(message: string): CanonicalAccount[] {
  const text = withScheme(message);
  const found = standingLinks(text).flatMap(standing => youtubeHandle(wholeHandleLink(text, standing)) ?? []);
  return [...new Set(found)].map(account => ({ platform: 'youtube' as const, account }));
}

/** Every distinct profile account the user linked in a message, with or without "https://", in order of appearance. */
export function profileLinksIn(message: string): CanonicalAccount[] {
  const seen = new Set<string>();
  const found: CanonicalAccount[] = [];
  for (const link of linksIn(withScheme(message))) {
    const parsed = parseProfileLink(link);
    if (!parsed) continue;
    const key = `${parsed.platform}:${parsed.account}`;
    if (seen.has(key)) continue;
    seen.add(key);
    found.push(parsed);
  }
  return found;
}
