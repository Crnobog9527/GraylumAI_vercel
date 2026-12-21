/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import {expect,it} from 'vitest';
import {chatHref,indexChats,type ChatMeta} from './chat-history';

const chat=(sessionId:string,n:number,extra:Partial<ChatMeta>={}):ChatMeta=>({
 sessionId,title:sessionId,lastActivityAt:new Date(n*1000).toISOString(),category:'free',
 archived:false,pinned:false,hit:false, ...extra,
});
it('merges by activity within one account, suppresses unused adoptions and keeps original links',()=>{
 const draft={draftId:'d',topicSessions:[{sessionId:'topic',number:1}]};
 const chats=indexChats([
  ...Array.from({length:1000},(_,i)=>chat('c'+i,i,{accountId:'a'})),
  chat('other',2000,{accountId:'b'}),chat('loose',2000),
  chat('topic',1002,{category:'topic',accountId:'a',title:''}),chat('script',1001,{category:'work'}),
  chat('pinned',1,{accountId:'a',pinned:true}),chat('archive',2000,{accountId:'a',archived:true}),
 ],[draft]);
 const a={projectId:'a',account:'一',platform:'youtube',items:['script','adopted'].map(sessionId=>({
  sessionId,workItemId:sessionId,title:sessionId,brief:null,content:[],
 }))};
 const rows=chats.account(a);
 const recent=rows.filter(r=>!r.archived).slice(0,6);
 expect(recent.map(r=>r.sessionId)).toEqual(['pinned','topic','script','c999','c998','c997']);
 expect(chatHref(recent[1])).toBe('/app/positioning/d/topics?session=topic');
 expect(chatHref(recent[2])).toBe('/app/runtime?session=script');
 expect(rows).toHaveLength(1004);
 expect(rows.at(-1)?.sessionId).toBe('c0');
 expect(chats.topics(draft)).toEqual([]);
 expect(chats.free.get('')?.map(r=>r.sessionId)).toEqual(['loose']);
});

it('keeps old unbound topics out of account filters and preserves the original binding across strategy changes',()=>{
 const draft={draftId:'d',topicSessions:[{sessionId:'old',number:1},{sessionId:'bound',number:2}]};
 const a={projectId:'a',platform:'douyin',account:'一',items:[],strategyDraftId:'d'};
 const rows=[chat('old',1,{category:'topic',title:''}),chat('bound',2,{category:'topic',accountId:'b'})];
 const chats=indexChats(rows,[draft]);
 expect(chats.account(a)).toEqual([]);
 expect(chats.account({...a,projectId:'b',strategyDraftId:'other'}).map(r=>r.sessionId)).toEqual(['bound']);
 expect(chats.loose(new Set(['d'])).map(chatHref)).toEqual(['/app/positioning/d/topics?session=old']);
 expect(chats.loose(new Set())).toEqual([]);
 expect(chats.topics(draft).map(r=>r.title)).toEqual(['第一周选题']);
 const removed=indexChats(rows,[{...draft,conversationDeleted:true}]);
 expect(removed.topics(draft)).toEqual([]);
 expect(removed.bound.size).toBe(0);
});
