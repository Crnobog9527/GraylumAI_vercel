/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import {expect,it} from 'vitest';
import {offer} from './chat-intent';
it('requires a separate terminal model directive, regardless of user phrasing',()=>{
 for(const text of ['帮我策划下周选题，别再用上一周的主题','分析定位后给我一批选题','写第一条','<!--graylum:plan-->','引用 <!--graylum:plan-->','示例\n<!--graylum:plan-->\n结束'])expect(offer(text)).toBeNull();
 expect(offer('请确认账号\n<!--graylum:plan-->')).toEqual({kind:'plan'});
});
it('passes a suggested topic id or asks the user to choose, rejecting malformed ids',()=>{
 const id='aaaaaaaa-0000-4000-8000-aaaaaaaaaaaa';
 expect(offer('请确认\n<!--graylum:write:'+id+'-->')).toEqual({kind:'write',id});
 expect(offer('请选择\n<!--graylum:write:choose-->')).toEqual({kind:'write',id:'choose'});
 expect(offer('请确认\n<!--graylum:write:2-->')).toBeNull();
});
