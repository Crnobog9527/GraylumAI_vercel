/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it } from 'vitest';
import { withScheme } from '../../../../shared/profileLinks';
import { linksIn, profileLinksIn } from '../accountLinks';

// Owner 2026-12-07: a profile address typed without "https://" is read like any other.
describe('profile addresses without a scheme', () => {
  it('reads www, bare-domain, numbered, labelled and mentioned forms', () => {
    expect(profileLinksIn('www.tiktok.com/@alice,instagram.com/bob\n1) x.com/carol 抖音：douyin.com/user/MS4wLjABAAAAabcdefghijklmnopqrstuvwx')
      .map(item => item.platform)).toEqual(['tiktok', 'instagram', 'x', 'douyin']);
    expect(linksIn(withScheme('看看@www.youtube.com/@DAOJIE 和 youtube.com/@qiuzhi2046。')))
      .toContain('https://youtube.com/@qiuzhi2046');
  });
  it('reads an address written right after a list number or a label', () => {
    for (const text of ['1.www.tiktok.com/@amy', '2)tiktok.com/@amy', 'TikTok:tiktok.com/@amy', '主页:tiktok.com/@amy']) {
      expect(profileLinksIn(text)).toEqual([{ platform: 'tiktok', account: 'amy' }]);
    }
  });
  it('an address in another address\'s query is not a link, and third-party text is read as before', () => {
    for (const outer of ['https://evil.example/r?to=a,', 'www.evil.example/r?to=a,', 'evil.example/r#a,',
      'https://evil.example/r/a,', 'www.evil.example/r/a,', 'evil.example/r/a,b,', '看https://evil.example/r/a,', 'x.com/a?s=1,']) {
      expect(profileLinksIn(`${outer}x.com/elon`).map(item => item.account)).not.toContain('elon');
    }
    expect(linksIn('follow instagram.com/nike')).toEqual([]);
  });
  it('a comma-joined list of platform addresses is still read whole', () => {
    expect(profileLinksIn('1.www.tiktok.com/@alice,instagram.com/bob,x.com/carol').map(item => item.account)).toEqual(['alice', 'bob', 'carol']);
    expect(profileLinksIn('(https://x.com/dave,x.com/erin，还有x.com/frank').map(item => item.account)).toEqual(['dave', 'erin', 'frank']);
  });
  it('a site named without a path, an email and an address inside another string are not links', () => {
    for (const text of ['我在 youtube.com 上看的', 'me@x.com/abc', 'https://evil.example/youtube.com/@a', 'notyoutube.com/@a']) {
      expect(profileLinksIn(text)).toEqual([]);
    }
  });
});
