/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import {createHash} from 'node:crypto';
import {priceSchema,requestFor,outputPressureCriterion} from './sampling';
import {openRouterCallBound} from '../../packages/api/src/services/turn/provider/openRouterPolicy';
import {decimal} from '../../packages/api/src/services/turn/provider/decimal';

/*
 * POSITIONING-FIX 2026-12-07: the full #665 matrix for Opus 5.5 on the anthropic route, so positioning conversations
 * (phase skill, interactive reasoning effort medium) can have a non-fusion billing profile. Owner approved about 10 USD
 * ("同意花约 10 美元测试 Opus 5.5 用于定位对话"); the exact cap is the manifest's actualCapUsd.
 *
 * Same request bodies as the October Sonnet matrix (requestFor), one route only, every sample at effort medium:
 * two output-stress samples (O 2048), 15 cells x 4 variants (O 1024) and 12 message-stress samples. The sum of the
 * per-call upper bounds is far above the cap, so the executor gates on spend instead: a sample is sent only while the
 * known actual spend plus that sample's upper bound stays within actualCapUsd. Cheap samples go first.
 */
export const OPUS_ID='payg-profile-20261207-opus';
export const opusDecision='Owner 2026-12-07 via controller-15: 同意花约 10 美元测试 Opus 5.5 用于定位对话';
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
const money=(n:bigint)=>`${n/1000000000000n}.${String(n%1000000000000n).padStart(12,'0')}`;
const categories=['chinese','english','code','json','tools'] as const;
const MODEL='anthropic/claude-opus-5.5';

export function createOpusPlan(input:unknown,actualCapUsd='10'){
 const prices=priceSchema.parse(input);
 const r=prices.routes.find(route=>route.model===MODEL);
 if(prices.routes.length!==1||!r||r.endpointTag!=='anthropic'||r.reasoning.length!==1)throw new Error('OPUS_ROUTE_REQUIRED');
 const reasoning=r.matrixReasoning;
 if(JSON.stringify(r.reasoning[0])!==JSON.stringify(reasoning))throw new Error('OPUS_REASONING_MISMATCH');
 const samples:Array<Record<string,unknown>&{id:string;upperUsd:string}>=[],requests:Array<{id:string;body:string}>=[];
 const add=(category:typeof categories[number],band:string,variant:number,target:number,O:number,kind:string,messageCount?:number)=>{
  const id=`${MODEL}:${kind}:${category}:${band}:${variant}:opus1`;
  const {body,providerLimits}=requestFor(r,category,target,variant,O,reasoning,messageCount,
   kind==='matrix'&&category==='json'&&band==='large',kind==='output');
  const B=Buffer.byteLength(body),T=B+8192,parsed=JSON.parse(body);
  const schemaBytes=(parsed.tools??[]).reduce((n:number,t:{function:{parameters:unknown}})=>n+Buffer.byteLength(JSON.stringify(t.function.parameters)),0);
  if(B>196608||parsed.messages.length>128||schemaBytes>16384)throw new Error('SAMPLE_PROFILE_EXCEEDED');
  const upperUsd=openRouterCallBound(providerLimits,O,T).upperUsd;
  if(decimal(upperUsd)>decimal(r.perCallCap))throw new Error(`PER_CALL_BUDGET_EXCEEDED:${id}`);
  samples.push({id,model:r.model,endpointTag:r.endpointTag,category,band,variant,kind,B,T,O,reasoning,
   approvedCap:r.perCallCap,spendCapUsd:upperUsd,requestHash:hash(body),messages:parsed.messages.length,
   tools:(parsed.tools??[]).length,schemaBytes,cache:'explicit-ephemeral',upperUsd,P:null,rB:null,rT:null,status:'NOT_RUN'});
  requests.push({id,body});
 };
 for(let v=0;v<2;v++)add(v?'code':'chinese','output-stress',v,4096,2048,'output');
 for(const category of categories)for(const [band,maximum] of [['small',4096],['medium',32768],['large',196608]] as const)
  for(let variant=0;variant<4;variant++)add(category,band,variant,band==='small'&&variant===0?0:
   variant===3?maximum:Math.floor(maximum*(0.91+variant*0.025)),1024,'matrix');
 for(const count of [64,96,128])for(const length of ['short','long'])for(let v=0;v<2;v++)
  add('english',`${length}-${count}`,v,length==='short'?16384:180000,1024,'messages',count);
 // Cheapest first: if the cap stops the batch, the fewest large samples are left unsent.
 const order=samples.map((s,index)=>({s,index})).sort((a,b)=>Number(a.s.B)-Number(b.s.B)||a.index-b.index).map(x=>x.s);
 const totalUsd=money(order.reduce((n,s)=>n+decimal(s.upperUsd),0n));
 const manifest={version:1,batch:{id:OPUS_ID,previous:[]},supersedes:[],decision:opusDecision,
  actualCapUsd,pricesHash:hash(JSON.stringify(prices)),priceSource:prices.source,currentPricesVerified:prices.currentVerified,
  maxMessages:128,reasoning,outputPressureCriterion,
  distinctMatrixSamples:order.filter(s=>s.kind==='matrix').length,
  messageStressSamples:order.filter(s=>s.kind==='messages').length,
  outputStressSamples:order.filter(s=>s.kind==='output').length,calls:order.length,
  totals:{[MODEL]:totalUsd},totalUsd,actualCalls:0,actualUsd:'0',
  blockers:['REAL_SAMPLING_NOT_AUTHORIZED','PROFILE_EVIDENCE_NOT_COLLECTED'],samples:order};
 return {manifest:{...manifest,manifestHash:hash(JSON.stringify(manifest))},requests};
}
