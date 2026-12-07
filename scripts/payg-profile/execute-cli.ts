/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import {mkdir,open,readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {homedir} from 'node:os';
import {join,resolve} from 'node:path';
export {failureCode} from './executor';
import {checkPriorAccounting} from './prior-accounting';
import {verifyProxyCountry} from './proxy-preflight';
import {executePlan,verifiedPlan,verifyCatalog,type Event} from './executor';
import {OPUS_ID} from './batch-opus';

export async function main(args:string[]){
 const [mode,pricesPath,manifestPath,approvedHash,authorization,...rest]=args;
 if(mode!=='execute-approved'||!pricesPath||!manifestPath||!approvedHash||rest.length
  ||authorization!=='owner-approved-test-balance-only')throw new Error('EXECUTION_AUTHORIZATION_REQUIRED');
 const prices=JSON.parse(await readFile(pricesPath,'utf8'));
 const manifest=JSON.parse(await readFile(manifestPath,'utf8'));
 const plan=verifiedPlan(prices,manifest,approvedHash);
 const stateRoot=join(homedir(),'.local','state','graylum','payg-profile');
 // Never assume a superseded but unaccounted batch remained unattempted.
 for(const retired of plan.manifest.supersedes){
  try{await readFile(join(stateRoot,retired,'attempted.lock'));throw new Error('SUPERSEDED_BATCH_ATTEMPTED');}
  catch(error){if((error as {code?:string}).code!=='ENOENT')throw error;}
 }
 await checkPriorAccounting(stateRoot,plan.manifest.batch.previous);
 const opus=plan.manifest.batch.id===OPUS_ID;
 const catalog=JSON.parse(await readFile(resolve(opus?'scripts/payg-profile/catalog-2026-12-07-opus.json'
  :'scripts/payg-profile/catalog-2026-10-06-r7.json'),'utf8'));
 // Validate without creating any persistent claim or loading a fallback credential.
 const key=process.env.GRAYLUM_PAYG_TEST_OPENROUTER_KEY;
 if(!key?.trim())throw new Error('APPROVED_TEST_CREDENTIAL_MISSING');
 const transport=fetch;
 const egressCountry=await verifyProxyCountry(transport);
 await verifyCatalog(prices,catalog,String(plan.manifest.samples[0].model),transport);
 // Stable per-manifest location prevents a restart or changed output path from sending twice.
 const directory=join(homedir(),'.local','state','graylum','payg-profile',plan.manifest.manifestHash);
 await mkdir(directory,{recursive:true,mode:0o700});
 const lock=await open(join(directory,'attempted.lock'),'wx',0o600);
 await lock.writeFile('One-shot batch. Never remove to resume automatically.\n');await lock.sync();await lock.close();
 const events:Event[]=[];
 const log=await open(join(directory,'events.jsonl'),'ax',0o600);
 const parent=await open(directory,'r');await parent.sync();await parent.close();
 const journal={events,append:async(event:Event)=>{await log.writeFile(JSON.stringify(event)+'\n');await log.sync();},
  saveObservation:async(id:string,source:string,observation:unknown)=>{
   const name=createHash('sha256').update(id).digest('hex');
   const file=await open(join(directory,`${name}-${source}.private.json`),'wx',0o600);
   try{await file.writeFile(JSON.stringify(observation));await file.sync();}finally{await file.close();}
  }};
 try{
  const result=await executePlan({prices,manifest,approvedHash,journal,transport,egressCountry,
   credential:async()=>key,preflight:model=>verifyCatalog(prices,catalog,model,transport),
   // Opus: about one minute per largest request, so one lane stays far below the route's per-minute input limit.
   pause:opus?sample=>new Promise(done=>setTimeout(done,Math.max(5000,Math.round(Number(sample.T)/204800*60000)))):undefined});
  await writeFile(join(directory,'report.json'),JSON.stringify(result,null,2)+'\n',{mode:0o600,flag:'wx'});
  const reason=events.findLast(e=>e.type==='halt')?.reason??null;
  console.log(JSON.stringify({manifestHash:approvedHash,attempts:events.filter(e=>e.type==='attempt').length,
   halted:reason!==null,reason}));
  if(reason!==null)process.exitCode=1;
 }finally{await log.close();}
}
