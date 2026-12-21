/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
export type ChatMeta = {
 sessionId:string; title:string; lastActivityAt:string; category:'free'|'topic'|'strategy'|'work';
 pinned:boolean; archived:boolean; accountId?:string; hit:boolean;
};
export type HistoryDraft = {
 draftId:string; sessionId?:string; businessName?:string; conversationDeleted?:boolean;
 topicSessionId?:string|null; topicSessions?:Array<{sessionId:string;number:number}>;
};
export type HistoryWork = {
 workItemId:string; sessionId:string; title:string; chatName?:string; brief:string|null;
 pinned?:boolean; archived?:boolean; deleted?:boolean; lastActivityAt?:string; uiRevision?:number; content?:unknown[];
};
export type HistoryAccount<W extends HistoryWork=HistoryWork> = {
 projectId:string; platform:string; account:string; displayName?:string; strategyDraftId?:string|null; items:W[];
};
export type ChatRow<W extends HistoryWork=HistoryWork> = ChatMeta & {draftId?:string; work?:W};

export const chatHref = (row:ChatRow) => row.draftId
 ? '/app/positioning/'+row.draftId+'/topics?session='+row.sessionId
 : '/app/runtime?session='+row.sessionId;
export const byActivity = (a:ChatMeta,b:ChatMeta) => Number(b.pinned)-Number(a.pinned)
 || Date.parse(b.lastActivityAt)-Date.parse(a.lastActivityAt) || a.sessionId.localeCompare(b.sessionId);

export function indexChats(rows:ChatMeta[],drafts:HistoryDraft[]){
 const index = new Map(rows.map(row=>[row.sessionId,row]));
 const free = new Map<string,ChatMeta[]>();
 for(const row of rows){
  if(row.category && row.category!=='free')continue;
  const key=row.accountId??'';
  if(!free.has(key))free.set(key,[]);
  free.get(key)!.push(row);
 }
 // A strategy can be shared or reassigned. Only the session binding identifies its account.
 const bound=new Map<string,ChatRow<never>[]>();
 const legacy=new Map<string,ChatRow<never>[]>();
 for(const draft of drafts){
  if(draft.conversationDeleted)continue;
  for(const {sessionId,number} of draft.topicSessions??[]){
   const meta=index.get(sessionId);
   if(meta?.category!=='topic')continue;
   const group=meta.accountId?bound:legacy,key=meta.accountId??draft.draftId;
   if(!group.has(key))group.set(key,[]);
   group.get(key)!.push({...meta,draftId:draft.draftId,title:meta.title||(number===1?'第一周选题':'对话 '+number)});
  }
 }
 function topics(draft:HistoryDraft){return legacy.get(draft.draftId)??[];}
 function loose(assigned:Set<string|null|undefined>):ChatRow<never>[]{
  const historical=drafts.filter(d=>assigned.has(d.draftId)).flatMap(topics);
  return [...free.get('')??[],...historical].sort(byActivity);
 }
 function account<W extends HistoryWork>(a:HistoryAccount<W>):ChatRow<W>[]{
  const work=a.items.flatMap(item=>{
   const meta=index.get(item.sessionId)??(item.content?.length||item.archived||item.pinned
    ? {category:'work' as const,sessionId:item.sessionId,lastActivityAt:item.lastActivityAt??'',hit:false} : undefined);
   // Adoption creates an empty session in the library. It becomes a conversation at first activity.
   if(item.deleted||meta?.category!=='work')return [];
   return [{...meta,work:item,title:item.chatName??item.title,pinned:!!item.pinned,archived:!!item.archived,
    lastActivityAt:item.lastActivityAt&&Date.parse(item.lastActivityAt)>Date.parse(meta.lastActivityAt)?item.lastActivityAt:meta.lastActivityAt}];
  });
  return [...free.get(a.projectId)??[],...bound.get(a.projectId)??[],...work].sort(byActivity);
 }
 return {free,index,account,topics,loose,bound};
}
