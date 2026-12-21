/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import {z} from 'zod';
import {decimal} from './decimal';
// Hard per-call deadlines: whitespace/keepalives never extend the body read.
export const OPENROUTER_RESPONSE_TIMEOUT_MS=240_000;
export const OPENROUTER_LOOKUP_TIMEOUT_MS=45_000;
export const openRouterLimits=z.object({
 providerSlug:z.string().regex(/^[a-z0-9][a-z0-9._/-]{0,127}$/),
 contextTokens:z.number().int().min(1).max(1_050_000),
 promptUsdPerMillion:z.string(),completionUsdPerMillion:z.string(),requestUsd:z.string(),
 // MODEL-PRICING-SYNC / #572: total price of one cache-written token. Optional; absent on older quotes.
 cacheWriteUsdPerMillion:z.string().optional(),
 // LIB-2d (0286): the route's price per input image (snapshot `image`), "0" when it has none.
 // Present only on a route admitted for image input; it then also caps OpenRouter max_price.image.
 imageUsd:z.string().optional(),
 // POSITIONING-FIX (2026-12-08): the most prompt tokens a request of this quote can carry, set by a turn-core quote from its
 // billing profile (chatQuote): at most contextTokens. Absent (older quotes, fusion, BILL2 windows): the whole context window.
 // The adapter refuses a request whose prompt could exceed it (requestPromptTokensUpper), so the bound below stays a worst case.
 promptTokensUpper:z.number().int().min(1).max(1_050_000).optional(),
}).strict().refine(value=>value.promptTokensUpper===undefined||value.promptTokensUpper<=value.contextTokens,
 {message:'BILL2_PROMPT_BOUND_ABOVE_CONTEXT'});
export type OpenRouterLimits=z.infer<typeof openRouterLimits>;
const scale=1_000_000_000_000n;
function formatted(n:bigint){return (n/scale).toString()+'.'+(n%scale).toString().padStart(12,'0');}
function wireNumber(value:string){
 const exact=decimal(value),number=Number(value);
 // Accept only a wire representation with exactly the frozen decimal digits.
 // This conversion never computes money; the actual bound uses bigint below.
 if(!Number.isFinite(number)||decimal(JSON.stringify(number))!==exact)throw new Error('BILL2_PRICE_WIRE_UNREPRESENTABLE');
 return number;
}
/** Prompt tokens a turn-core request frame adds to its bytes: the profile's templateTokens + marginTokens (both fixed at 4096 in
 * paygHostPolicy). A token is at least one byte of the request text, as in every body-measured bound (measureCallInput, bodyBound). */
export const PROMPT_FRAME_TOKENS=8192;
/** The most prompt tokens one request body can cost: its bytes without the inline image data URLs, plus each measured image's
 * token ceiling, plus the frame. */
export function requestPromptTokensUpper(bodyBytes:number,images:ReadonlyArray<{dataUrlBytes:number;tokensUpper:number}>){
 const dataUrlBytes=images.reduce((sum,image)=>sum+image.dataUrlBytes,0);
 return bodyBytes-dataUrlBytes+images.reduce((sum,image)=>sum+image.tokensUpper,0)+PROMPT_FRAME_TOKENS;
}
/** Reserve the quote's prompt ceiling (promptTokensUpper, else the entire provider context), not an estimate based on UTF-8 bytes.
 * Token acceptance remains the provider's responsibility; the local history
 * byte cap is only a transport bound. Actual settlement uses official usage.
 * max_price uses USD/million prompt/completion and USD/request.
 * Quotes are frozen in single-field form (deriveFrozenPrices): prompt already
 * is the highest input price, so cacheWriteUsdPerMillion never raises a
 * derived bound; it still counts if a quote states a higher write price.
 */
export function openRouterBound(value:OpenRouterLimits,maxOutputTokens:number){
 const limits=openRouterLimits.parse(value);
 if(!Number.isSafeInteger(maxOutputTokens)||maxOutputTokens<1||maxOutputTokens>=limits.contextTokens)throw new Error('BILL2_PROVIDER_CAPACITY');
 const listed=decimal(limits.promptUsdPerMillion),completion=decimal(limits.completionUsdPerMillion),request=decimal(limits.requestUsd);
 const write=limits.cacheWriteUsdPerMillion===undefined?0n:decimal(limits.cacheWriteUsdPerMillion);
 const prompt=write>listed?write:listed;
 const numerator=prompt*BigInt(limits.promptTokensUpper??limits.contextTokens)+completion*BigInt(maxOutputTokens);
 const bound=(numerator+999_999n)/1_000_000n+request;
 if(bound<=0n)throw new Error('BILL2_PROVIDER_QUOTE_INVALID');
 return {upperUsd:formatted(bound),routing:{allow_fallbacks:false as const,require_parameters:true as const,only:[limits.providerSlug],max_price:{
  prompt:wireNumber(limits.promptUsdPerMillion),completion:wireNumber(limits.completionUsdPerMillion),request:wireNumber(limits.requestUsd),
  ...(limits.imageUsd===undefined?{}:{image:wireNumber(limits.imageUsd)}),
 }}};
}


/** B is the final serialized request, including any cache block exactly once. */
export function measureCallInput(serializedRequest:string,protocolOverhead:number,safetyMargin:number){
  for(const value of [protocolOverhead,safetyMargin]){
    if(!Number.isSafeInteger(value)||value<0)throw new Error('BILL2_INPUT_PROFILE_INVALID');
  }
  const requestBytes=new TextEncoder().encode(serializedRequest).length;
  const promptTokensUpper=requestBytes+protocolOverhead+safetyMargin;
  if(requestBytes<1||!Number.isSafeInteger(promptTokensUpper))throw new Error('BILL2_INPUT_PROFILE_INVALID');
  return {requestBytes,promptTokensUpper};
}

/** v2 only: same price maxima, routing and 12-place upward rounding as v1.
 * imageTokensUpper (already inside promptTokensUpper) also bills the route's image price once per
 * token: an upper bound whether OpenRouter's `image` price is per image or per image token. */
export function openRouterCallBound(value:OpenRouterLimits,maxOutputTokens:number,promptTokensUpper:number,imageTokensUpper=0){
  const limits=openRouterLimits.parse(value);
  if(!Number.isSafeInteger(imageTokensUpper)||imageTokensUpper<0||imageTokensUpper>promptTokensUpper
    ||(imageTokensUpper>0&&limits.imageUsd===undefined))throw new Error('BILL2_IMAGE_PRICE_REQUIRED');
  const image=imageTokensUpper===0?0n:decimal(limits.imageUsd!)*BigInt(imageTokensUpper);
  if(!Number.isSafeInteger(promptTokensUpper)||promptTokensUpper<1
    ||!Number.isSafeInteger(maxOutputTokens)||maxOutputTokens<1
    ||promptTokensUpper+maxOutputTokens>limits.contextTokens)throw new Error('BILL2_PROVIDER_CAPACITY');
  const listed=decimal(limits.promptUsdPerMillion);
  const write=limits.cacheWriteUsdPerMillion===undefined?0n:decimal(limits.cacheWriteUsdPerMillion);
  const prompt=write>listed?write:listed;
  const numerator=prompt*BigInt(promptTokensUpper)+decimal(limits.completionUsdPerMillion)*BigInt(maxOutputTokens);
  const bound=(numerator+999_999n)/1_000_000n+decimal(limits.requestUsd)+image;
  if(bound<=0n)throw new Error('BILL2_PROVIDER_QUOTE_INVALID');
  return {upperUsd:formatted(bound),routing:openRouterBound(limits,maxOutputTokens).routing};
}
