/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import {expect,it} from 'vitest';
import {wantsPlan,wantsScript,writingTarget} from './chat-intent';
it('proposes planning only for an explicit request',()=>{
 for(const text of ['帮我规划下周的七个选题','给我一批视频主题','来几个选题','下周选题'])expect(wantsPlan(text)).toBe(true);
 for(const text of ['别帮我规划选题','帮我分析这些选题','什么是选题策划','你好'])expect(wantsPlan(text)).toBe(false);
});
it('resolves a script target by title or ordinal and asks when ambiguous',()=>{
 const items=[{id:'a',title:'周末出游'},{id:'b',title:'雨天摄影'}];
 expect(wantsScript('帮我把第二条写成口播稿')).toBe(true);
 expect(wantsScript('不要开始写稿')).toBe(false);
 expect(writingTarget('把第二条写成口播稿',items)).toBe('b');
 expect(writingTarget('第一条写成文章',items)).toBe('a');
 expect(writingTarget('撰写雨天摄影的脚本',items)).toBe('b');
 expect(writingTarget('继续写',items)).toBeNull();
 expect(writingTarget('写第一条和第二条',items)).toBeNull();
 expect(writingTarget('写第三条',items)).toBeNull();
});
