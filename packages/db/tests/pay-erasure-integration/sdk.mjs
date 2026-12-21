/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
export function syntheticSdk(createClient,profileId){
 const objects=new Set(['a','b','c'].map(name=>`${profileId}/${name}.png`));
 const calls=[];let mode='normal';let auth='present';
 const response=(value,status=200)=>new Response(JSON.stringify(value),{status,
  headers:{'Content-Type':'application/json','X-Supabase-Api-Version':'2024-01-01'}});
 const fetcher=async(url,init)=>{
  const target=new URL(String(url));assert.equal(target.origin,'https://erasure.invalid','all SDK I/O stays synthetic');
  const method=init?.method??'GET',body=init?.body?JSON.parse(String(init.body)):null;
  calls.push({path:target.pathname,method,body});
  if(target.pathname===`/auth/v1/admin/users/${profileId}`){
   if(method==='DELETE'){
    assert.deepEqual(body,{should_soft_delete:false});auth=mode==='auth_unknown'?'unknown':'absent';
    if(mode==='auth_unknown')throw new Error('synthetic timeout');return response({id:profileId});
   }
   assert.equal(method,'GET');
   return auth==='present'?response({id:profileId}):auth==='absent'?response({code:'user_not_found'},404):response({},503);
  }
  // Library erasure (LIB-2a) also scans its own bucket; this synthetic account holds no library objects.
  if(target.pathname==='/storage/v1/object/list-v2/library-documents')
   return response({hasNext:false,nextCursor:null,folders:[],objects:[]});
  // Avatar erasure (PROFILE-AVATAR) lists <profile id>/ in its bucket after the library; this account holds no avatar.
  if(target.pathname==='/storage/v1/object/list/profile-avatars'){
   assert.equal(method,'POST');assert.equal(body.prefix,profileId);assert.equal(body.limit,100);return response([]);
  }
  // Chat photo erasure lists <profile id>/ in its bucket after the avatar; this account holds none.
  if(['/storage/v1/object/list/chat-photos','/storage/v1/object/list/avatar-video'].includes(target.pathname)){
   assert.equal(method,'POST');assert.equal(body.prefix,profileId);assert.equal(body.limit,100);return response([]);
  }
  if(target.pathname==='/storage/v1/object/list-v2/ticket-attachments'){
   assert.ok(body.limit>=1&&body.limit<=1000);assert.equal(body.with_delimiter,false);assert.equal(body.offset,undefined);
   // STORAGE-R2: pages resume after a name (startAfter, the R2 file store's S3 start-after); the opaque cursor is still served.
   if(mode==='page_failure'&&(body.cursor||body.startAfter))return response({},403);
   const after=body.startAfter??(body.cursor?body.cursor.slice(7):'');
   const rows=[...objects].filter(key=>key.startsWith(body.prefix)&&key>after).sort();
   const offset=0;const end=Math.min(2,body.limit);
   return response({hasNext:end<rows.length,nextCursor:end<rows.length?`opaque:${rows[end-1]}`:null,folders:[],
    objects:rows.slice(offset,end).map(key=>({name:key,id:key}))});
  }
  assert.equal(target.pathname,'/storage/v1/object/ticket-attachments');assert.equal(method,'DELETE');
  assert.ok(body.prefixes.length);for(const path of body.prefixes){assert.ok(objects.has(path));objects.delete(path);}
  return response([]);
 };
 const client=createClient('https://erasure.invalid','synthetic-key',{global:{fetch:fetcher},
  auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
 return {client,objects,calls,setMode:value=>{mode=value;},setAuth:value=>{auth=value;},
  authDeletes:()=>calls.filter(c=>c.method==='DELETE'&&c.path.startsWith('/auth/')).length,
  storageDeletes:()=>calls.filter(c=>c.method==='DELETE'&&c.path.startsWith('/storage/')).length};
}
