/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import {expect,it} from 'vitest';
import {chatHref,indexChats,type ChatMeta} from './chat-history';

const chat=(sessionId:string,n:number,extra:Partial<ChatMeta>={}):ChatMeta=>({
 sessionId,title:sessionId,lastActivityAt:new Date(n*1000).toISOString(),category:'free',
 archived:false,pinned:false,hit:false, ...extra,
});
it('merges by activity within one account, suppresses unused adoptions and keeps original links',()=>{
 const chats=indexChats([
  ...Array.from({length:1000},(_,i)=>chat('c'+i,i,{accountId:'a'})),
  chat('other',2000,{accountId:'b'}),chat('loose',2000),
  chat('topic',1002,{category:'topic',title:''}),chat('script',1001,{category:'work'}),
  chat('pinned',1,{accountId:'a',pinned:true}),chat('archive',2000,{accountId:'a',archived:true}),
 ]);
 const a={projectId:'a',account:'一',platform:'youtube',items:['script','adopted'].map(sessionId=>({
  sessionId,workItemId:sessionId,title:sessionId,brief:null,content:[],
 }))};
 const draft={draftId:'d',topicSessions:[{sessionId:'topic',number:1}]};
 const rows=chats.account(a,draft);
 const recent=rows.filter(r=>!r.archived).slice(0,6);
 expect(recent.map(r=>r.sessionId)).toEqual(['pinned','topic','script','c999','c998','c997']);
 expect(chatHref(recent[1])).toBe('/app/positioning/d/topics?session=topic');
 expect(chatHref(recent[2])).toBe('/app/runtime?session=script');
 expect(rows).toHaveLength(1004);
 expect(rows.at(-1)?.sessionId).toBe('c0');
 expect(chats.topics({...draft,conversationDeleted:true})).toEqual([]);
 expect(chats.free.get('')?.map(r=>r.sessionId)).toEqual(['loose']);
});
