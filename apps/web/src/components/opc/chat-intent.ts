/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// Parse only the model's final control line. It may suggest a dialog, never start a request.
export function offer(reply?:string|null){
 const lines=reply?.trimEnd().split('\n');
 const last=lines?.pop()?.trim();
 if(!lines?.join('\n').trim()||!last)return null;
 if(last==='<!--graylum:plan-->')return {kind:'plan'} as const;
 const id=last.match(/^<!--graylum:write:(choose|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})-->$/i)?.[1];
 return id?{kind:'write',id} as const:null;
}
