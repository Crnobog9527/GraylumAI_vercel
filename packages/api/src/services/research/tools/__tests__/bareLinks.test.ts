/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it } from 'vitest';
import { linksIn, profileLinksIn } from '../accountLinks';

// Owner 2026-12-07: a profile address typed without "https://" is read like any other.
describe('profile addresses without a scheme', () => {
  it('reads www, bare-domain, numbered, labelled and mentioned forms', () => {
    expect(profileLinksIn('www.tiktok.com/@alice,instagram.com/bob\n1) x.com/carol 抖音：douyin.com/user/MS4wLjABAAAAabcdefghijklmnopqrstuvwx')
      .map(item => item.platform)).toEqual(['tiktok', 'instagram', 'x', 'douyin']);
    expect(linksIn('看看@www.youtube.com/@DAOJIE 和 youtube.com/@qiuzhi2046。'))
      .toContain('https://youtube.com/@qiuzhi2046');
  });
  it('a site named without a path, an email and an address inside another string are not links', () => {
    for (const text of ['我在 youtube.com 上看的', 'me@x.com/abc', 'https://evil.example/youtube.com/@a', 'notyoutube.com/@a']) {
      expect(profileLinksIn(text)).toEqual([]);
    }
  });
});
