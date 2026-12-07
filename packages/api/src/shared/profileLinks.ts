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

/** A platform address as it may stand in a comma-joined list: bare or full, after a list number or a label. */
const PLATFORM_ADDRESS = new RegExp('^(?:\\d{1,2}[.)]|[A-Za-z]{1,12}:(?!//))?@?(?:https?://)?(?:(?:www|m|mobile|space|v)\\.)?'
  + SITES + '/', 'i');
/**
 * An ASCII comma may be part of another address ("evil.example/a,x.com/b", "…?to=a,x.com/b"). Completed after one only when
 * every address joined before it is a platform's own, without a query: nothing inside someone else's address starts a link.
 */
function insideAnotherAddress(before: string): boolean {
  if (!before.endsWith(',')) return false;
  const run = /[\x21-\x7e]*$/.exec(before)![0];
  return run.split(',').some(part => /[/?#]/.test(part)
    && (/[?#]/.test(part) || !PLATFORM_ADDRESS.test(part.replace(/^[(\[<"'{]+/, ''))));
}

export const withScheme = (text: string): string => text.replace(MENTION, '')
  .replace(BARE, (address: string, offset: number, whole: string) => {
    const before = whole.slice(Math.max(0, offset - 2000), offset);
    if (insideAnotherAddress(before)) return address;
    // After a list number or a label ("1.", "ig:") the completed link needs its own start.
    return (/[.):]$/.test(before) ? ' ' : '') + 'https://' + address;
  });
