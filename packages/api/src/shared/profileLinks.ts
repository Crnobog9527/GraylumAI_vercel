/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// A profile address typed without "https://" ("www.youtube.com/@name", "youtube.com/@name") is still an address (Owner
// 2026-12-07): the scheme is added, never asked for. The page uses this for the card's link box and the host before it
// reads the links of a message, so both see the same links. A path is required: naming a site is not a link.
const SITES = '(?:youtube\\.com|youtu\\.be|tiktok\\.com|x\\.com|twitter\\.com|instagram\\.com|bilibili\\.com|b23\\.tv'
  + '|weibo\\.(?:com|cn)|xiaohongshu\\.com|xhslink\\.com|douyin\\.com|iesdouyin\\.com)';
// Where an address may start: the text's start, a space, bracket, quote or comma, non-ASCII text, a list number or a label.
const STARTS = '(?<=^|[\\s(\\[<"\'{,;]|[^\\x00-\\x7f]|[^\\x00-\\x7f]:|(?:^|\\s)(?:\\d{1,2}[.)]|[A-Za-z]{1,12}:))';
const BARE = new RegExp(STARTS + '(?:(?:(?:www|m|mobile|space|v)\\.)?' + SITES + '|www\\.[a-z0-9-]+(?:\\.[a-z0-9-]+)+)(?=/[^\\s/])', 'gi');
/** "@www.youtube.com/…" or "@https://…", as a mention pastes it: the "@" is not part of the address. */
const MENTION = /(?<=^|\s)@(?=https?:\/\/|www\.)/gi;

export const withScheme = (text: string): string => text.replace(MENTION, '').replace(BARE, 'https://$&');
