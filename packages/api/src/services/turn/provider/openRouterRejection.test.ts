/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {it,expect} from 'vitest';
import {openRouterRejection} from './openRouterRejection';
import type {TransportObservation} from './fixtureAdapter';
const identity={provider:'openrouter',account:'synthetic',model:'test/model',protocol:'openrouter-chat-v1' as const};
const requestHash='a'.repeat(64);
function observation(body:unknown,stream=false):TransportObservation {
 const rawBody=typeof body==='string'?body:JSON.stringify(body),bytes=Buffer.from(rawBody);
 const sourceHash=createHash('sha256').update(bytes).digest('hex');
 return {rawBody,rawBodyBase64:bytes.toString('base64'),sourceHash,httpStatus:402,complete:true,transportIssue:null,
  ...(stream?{stream:true,rawBody:'',rawBodyBase64:gzipSync(bytes).toString('base64'),rawBodyEncoding:'gzip-base64',
   rawBodyByteLength:bytes.length,rawBodySha256:sourceHash,observedByteLength:bytes.length}:{})};
}
const error=(limit_source='openrouter_key_limit')=>({error:{code:402,message:'synthetic refusal',metadata:{limit_source}}});
it.each(['openrouter_key_limit','openrouter_credits','openrouter_in_flight_budget'])('accepts complete %s before generation',source=>{
 for(const stream of [false,true])expect(openRouterRejection(observation(error(source),stream),identity,requestHash))
  .toMatchObject({evidenceKind:'provider_rejection',cost:null,final:false,providerId:null,requestHash});
});
it.each([400,401,403,408,429,500,502,503,200])('never turns HTTP %s into a zero cost proof',httpStatus=>{
 expect(openRouterRejection({...observation(error()),httpStatus},identity,requestHash)).toBeNull();
});
it.each([
 {complete:false},{transportIssue:'body_timeout'},{transportIssue:'body_interrupted'},{generationId:'invalid id'},
 {sourceHash:'b'.repeat(64)},
])('rejects incomplete or contradictory transport %j',patch=>{
 expect(openRouterRejection({...observation(error()),...patch},identity,requestHash)).toBeNull();
});
it.each([
 {...error(),id:'gen-1'},
 {...error(),usage:{cost:0}},{...error(),choices:[]},{...error(),output:[]},
 {error:{code:'402',metadata:{limit_source:'openrouter_key_limit'}}},
 '{"error":{"code":200,"code":402,"message":"x","metadata":{"limit_source":"openrouter_key_limit"}}}',
 'data: {"error":{"code":402}}\n\n',
])('rejects bodies without exclusive no-generation evidence %#',body=>{
 expect(openRouterRejection(observation(body),identity,requestHash)).toBeNull();
});

// POSITIONING-FIX 2026-12-07: a complete 402 is never charged whatever its metadata says (staging turns 7008-7019 carried a
// metadata the old whitelist did not know, and were left unknown). Generation evidence anywhere in the body still refuses it.
it.each([
 {error:{code:402,message:'no metadata'}},error('unknown'),
 {error:{code:402,message:'key limit',metadata:{provider_name:null,reason:'key_limit_exceeded',detail:{scope:'key'}}},user_id:'u'},
 {error:{code:402,message:'credits',metadata:{limit_source:'openrouter_credits'},type:'insufficient_credits'},user_id:null,note:'x'},
])('accepts any complete 402 error envelope %#',body=>{
 for(const stream of [false,true])expect(openRouterRejection(observation(body,stream),identity,requestHash))
  .toMatchObject({evidenceKind:'provider_rejection',cost:null,final:false});
});
it.each([
 {error:{code:402,message:'x',metadata:{usage:{prompt_tokens:1}}}},{error:{code:402,message:'x'},choices:[]},
 {error:{code:402,message:'x',metadata:{nested:[{output:[]}]}}},{error:{code:402,message:'x'},total_cost:'0'},
])('still refuses a 402 that carries generation evidence %#',body=>{
 expect(openRouterRejection(observation(body),identity,requestHash)).toBeNull();
});

// Structural replay of the audited incident; every value is synthetic.
it('accepts audited harmless envelope fields without dropping financial guards',()=>{
 const body={...error(),user_id:'synthetic-user',error:{...error().error,
  metadata:{limit_source:'openrouter_key_limit',provider_name:null}}};
 for(const stream of [false,true]){
  expect(openRouterRejection(observation(body,stream),identity,requestHash)).toMatchObject({evidenceKind:'provider_rejection'});
  expect(openRouterRejection({...observation(body,stream),generationId:'gen-synthetic'},identity,requestHash))
   .toMatchObject({evidenceKind:'provider_rejection_pending',providerId:'gen-synthetic',cost:null,final:false});
 }
 for(const value of [{...body,cost:0},{...body,usage:{}},{...body,output:[]},
  {...body,user_id:{usage:{cost:0}}},{...body,error:{...body.error,metadata:{...body.error.metadata,cost:0}}}]){
  expect(openRouterRejection(observation(value),identity,requestHash)).toBeNull();
 }
});

// 0261: other complete pre-generation refusals are only pending proofs, confirmed later by a lookup.
const refusal=(code:number,metadata?:unknown)=>({error:{code,message:'synthetic refusal',...(metadata===undefined?{}:{metadata})}});
const withId=(o:TransportObservation,httpStatus:number)=>({...o,httpStatus,generationId:'gen-synthetic-1'});
it.each([400,401,403,422,429])('treats a complete HTTP %s refusal with a generation id as a pending proof only',status=>{
 for(const stream of [false,true])for(const metadata of [undefined,{provider_name:null,reasons:['region']}])
  expect(openRouterRejection(withId(observation(refusal(status,metadata),stream),status),identity,requestHash))
   .toMatchObject({evidenceKind:'provider_rejection_pending',providerId:'gen-synthetic-1',cost:null,final:false});
 // Without a generation id nothing can confirm it, so it is never a proof.
 expect(openRouterRejection({...observation(refusal(status)),httpStatus:status},identity,requestHash)).toBeNull();
});
it.each([
 [403,refusal(402)],[403,{...refusal(403),choices:[]}],[403,refusal(403,'text')],[403,{error:{code:403}}],
 [408,refusal(408)],[404,refusal(404)],[500,refusal(500)],[503,refusal(503)],
])('rejects HTTP %s with a body that is not an exclusive refusal %#',(status,body)=>{
 expect(openRouterRejection(withId(observation(body),status),identity,requestHash)).toBeNull();
});
it('ARCH-FIX G1: accepts a single-copy body and stores its text once',()=>{
 const {rawBodyBase64:dropped,...single}=observation(error());void dropped;
 const proof=openRouterRejection(single,identity,requestHash);
 expect(proof).toMatchObject({evidenceKind:'provider_rejection',rawBody:JSON.stringify(error())});
 expect(proof?.transport).not.toHaveProperty('rawBody');expect(proof?.transport).not.toHaveProperty('rawBodyBase64');
 expect(openRouterRejection({...single,rawBody:single.rawBody+' '},identity,requestHash)).toBeNull();
});
