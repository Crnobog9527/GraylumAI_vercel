/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { parseExactJson } from './decimal';
import { openRouterObservationBytes, openRouterReceiptTransport, validGenerationId } from './openRouterEvidence';
import { unknownEvidence, type CallIdentity, type TransportObservation } from './fixtureAdapter';

/*
 * A complete HTTP 402 from the official POST: the platform account (key limit, credits, in-flight budget) could not pay, so no
 * generation ran and nothing is charged (Owner item 53, MASTER_PLAN 2.1 "402 不计费"). The body only has to be OpenRouter's error
 * envelope; its metadata wording varies (staging turns 7008-7019 on 2026-12-07 carried a 663-byte 402 whose metadata the old
 * three-value whitelist did not know, so the turn was left "unknown" and the page offered a retry that could never succeed).
 * Anything that looks like a generation (choices, usage, cost, output, anywhere in the body) still refuses the proof.
 */
const GENERATION_KEYS=new Set(['choices','usage','cost','total_cost','output','output_text']);
const carriesGeneration=(value:unknown,depth=0):boolean=>{
  if(depth>8)return true;
  if(Array.isArray(value))return value.some(item=>carriesGeneration(item,depth+1));
  if(!value||typeof value!=='object')return false;
  return Object.entries(value).some(([key,item])=>GENERATION_KEYS.has(key)||carriesGeneration(item,depth+1));
};
// Envelope fields beside error (user_id and whatever OpenRouter adds) are allowed; a top-level id would name a generation.
const rejection = z.object({id:z.never().optional(),error:z.object({code:z.literal(402),message:z.string(),
  metadata:z.record(z.string(),z.unknown()).optional()}).passthrough()}).passthrough();

/** Other complete pre-generation refusals (0261). Metadata is shape-checked only and never stored. */
export const PRE_GENERATION_REFUSALS:ReadonlySet<number>=new Set([400,401,403,422,429]);
const refusal=(status:number)=>z.object({user_id:z.string().nullable().optional(),error:z.object({code:z.literal(status),
  message:z.string(),metadata:z.record(z.string(),z.unknown()).optional()}).strict()}).strict();

/** Only the complete official POST refusal, never a lookup or an SSE error.
 * No missing usage is treated as zero: SQL receives a distinct rejection proof.
 * A 402 may settle at once; any other refusal is only pending until a lookup confirms no generation.
 */
export function openRouterRejection(observation:TransportObservation, identity:CallIdentity, requestHash:string) {
  const status=observation.httpStatus;
  if(identity.provider!=='openrouter'||identity.protocol!=='openrouter-chat-v1'||
    status===undefined||status!==402&&!(PRE_GENERATION_REFUSALS.has(status)&&observation.generationId!==undefined)||
    !observation.complete||observation.transportIssue||
    (observation.generationId!==undefined&&!validGenerationId(observation.generationId))||
    !/^[a-f0-9]{64}$/.test(requestHash))return null;
  try {
    const bytes=openRouterObservationBytes(observation);
    if(bytes.length>65536)return null;
    const raw=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
    if(observation.rawBodyEncoding!=='gzip-base64'&&raw!==observation.rawBody)return null;
    // Reject duplicate keys before Zod sees JSON.parse's last-key-wins object.
    parseExactJson(raw,65536);
    const value:unknown=JSON.parse(raw);
    if(!(status===402?rejection:refusal(status)).safeParse(value).success||status===402&&carriesGeneration(value))return null;
    const sourceHash=createHash('sha256').update(bytes).digest('hex');
    if(sourceHash!==observation.sourceHash)return null;
    return {...unknownEvidence(identity),source:'response',sourceHash,rawBody:raw,
      providerId:observation.generationId??null,
      evidenceKind:observation.generationId?'provider_rejection_pending' as const:'provider_rejection' as const,
      requestHash,transport:openRouterReceiptTransport(observation)};
  } catch { return null; }
}
