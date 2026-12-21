/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { z } from 'zod';
import { readReasoningConfig } from '../../../shared/modelReasoning';
import { rowFor, type ConfigurationRows } from '../settings/settingsRows';
import { RUNTIME_PAYG_PROVIDERS_SETTING } from '../settingKeys';
import { actualCallBound } from '../provider/actualBound';
import type { OpenRouterLimits } from '../provider/openRouterPolicy';
import { frozenReasoningFields, type ReasoningPolicy } from './reasoningPolicy';
import { imageInputPolicy, type ImageInputPolicy } from '../provider/imageInput';

/*
 * BILL-ACTUAL PR-4 (Owner 2026-12-08, "新模型启用即可用"): a model is usable when its row is active, it has a route this OpenRouter
 * workspace may use, that route has a price and a context length in the model's snapshot, its reasoning setting is valid for the
 * use, and one smallest call fits under the stop-loss U_fast. No billing profile, sampled evidence or code allow-list: a call is
 * billed on its own request (turn_call_begin, provider/actualBound.ts) and budget_conflict blocks a model whose receipt ever runs
 * past the bound.
 *
 * The workspace's usable providers are a setting of the environment (runtime_payg_providers), not code: the staging workspace
 * only takes bring-your-own-key providers and refuses every other route with 404 "restricted to BYOK capacity" (Qwen on alibaba),
 * and production's workspace need not be the same. Missing or invalid, every model is refused.
 */
export const paygProvidersSetting = z.object({
  version: z.literal(1),
  allowedProviders: z.array(z.string().trim().min(1).max(128)).min(1).max(16),
}).strict();

/** runtime_payg: the per-call billing switch, its version and the per-model concurrency. `profiles` is an earlier release's
 * billing profiles, kept in the stored value so that release can be redeployed; this release never reads it. */
export const runtimePaygSettings = z.object({
  version: z.literal(1), enabled: z.boolean(), policyVersion: z.string().trim().min(1).max(128),
  modelConcurrency: z.record(z.string(), z.unknown()).optional(),
  profiles: z.array(z.unknown()).optional(),
}).strict();

/** The fixed per-request rules every call keeps without a profile (the values every approved profile carried). */
export const REQUEST_RULES = { templateTokens: 4096, marginTokens: 4096, maxBytes: 196_608, maxMessages: 128, maxSchemaBytes: 16_384 } as const;
/** What a quote records in place of a profile's version and evidence (identity only; no check reads them). */
export const ROUTE_ADMISSION_VERSION = 'bill-actual-route-v1';

export type RouteRefusal = 'providers_unset' | 'no_route' | 'route_not_allowed';
export type RouteChoice = { ok: true; tag: string }
  | { ok: false; reason: RouteRefusal; routes: string[]; allowed: string[]; configured?: string };

/** The providers this environment's OpenRouter workspace may route to; undefined when the setting is missing or invalid. */
export function allowedProviders(configuration: ConfigurationRows): string[] | undefined {
  const row = rowFor(configuration, RUNTIME_PAYG_PROVIDERS_SETTING);
  const parsed = paygProvidersSetting.safeParse(row.error ? null : row.data?.value);
  return parsed.success ? parsed.data.allowedProviders : undefined;
}

/**
 * The one route a model's calls are locked to: the route its reasoning setting names (the administrator's choice) when there is
 * one, otherwise the single route that is both priced in the snapshot and allowed here. The route must be in the model's catalog,
 * in its price snapshot and in the allowed list. More than one candidate without a named route is refused, never guessed.
 */
export function chooseRoute(config: unknown, pricedTags: readonly string[], allowed: readonly string[] | undefined): RouteChoice {
  const catalog = readReasoningConfig(config).catalog;
  const listed = new Set(catalog?.endpoints.map(endpoint => endpoint.tag) ?? []);
  const routes = pricedTags.filter(tag => listed.has(tag));
  if (!allowed) return { ok: false, reason: 'providers_unset', routes, allowed: [] };
  const configured = readReasoningConfig(config).route;
  if (configured) {
    return routes.includes(configured) && allowed.includes(configured) ? { ok: true, tag: configured }
      : { ok: false, reason: 'route_not_allowed', routes, allowed: [...allowed], configured };
  }
  const usable = routes.filter(tag => allowed.includes(tag));
  return usable.length === 1 ? { ok: true, tag: usable[0]! } : { ok: false, reason: 'no_route', routes, allowed: [...allowed] };
}

const PROVIDER_NAMES: Readonly<Record<string, string>> = {
  alibaba: '阿里云', anthropic: 'Anthropic', openai: 'OpenAI', 'google-ai-studio': 'Google AI Studio', 'google-vertex': 'Google Vertex',
  'amazon-bedrock': 'Amazon Bedrock', azure: 'Azure', deepinfra: 'DeepInfra', together: 'Together', fireworks: 'Fireworks',
};
/** A route's provider as the administrator knows it: "alibaba/us-east-1" is 阿里云. */
const providerName = (tag: string) => { const base = tag.split('/')[0]!; return PROVIDER_NAMES[base] ?? base; };
const names = (tags: readonly string[]) => [...new Set(tags.map(providerName))].join('、');

/** The plain reason an administrator is shown for a refused route (the model page, enabling a model, a module's model). */
export function routeRefusalText(choice: Extract<RouteChoice, { ok: false }>): string {
  if (choice.reason === 'providers_unset') return '当前环境还没有设置 OpenRouter 可走的线路，所有模型都暂时不能用。';
  const allowed = `当前账号只能走 ${names(choice.allowed)} 的线路`;
  if (choice.reason === 'route_not_allowed') return `这个模型的思考设置选的是 ${providerName(choice.configured!)} 线路，${allowed}。`
    + '请在模型的思考设置里换一条可走的线路。';
  if (!choice.routes.length) return '这个模型还没有价格快照里的线路，先刷新一次价格再试。';
  const usable = choice.routes.filter(tag => choice.allowed.includes(tag));
  if (usable.length > 1) return `这个模型有 ${names(usable)} 多条可走线路，请在模型的思考设置里选定一条。`;
  return `这个模型在 OpenRouter 上只有 ${names(choice.routes)} 线路，${allowed}。`;
}

/** The route's image allowance (LIB-2d), set on the model row by the administrator only for a model that reads images. */
export function modelImageInput(config: unknown): ImageInputPolicy | undefined {
  const value = config && typeof config === 'object' && !Array.isArray(config) ? (config as Record<string, unknown>).imageInput : undefined;
  const parsed = imageInputPolicy.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/** The route's own output ceiling in the catalog (undefined when the catalog states none). */
export function routeOutputLimit(config: unknown, tag: string): number | undefined {
  const endpoint = readReasoningConfig(config).catalog?.endpoints.find(item => item.tag === tag);
  return endpoint?.maxCompletionTokens ?? undefined;
}

/** Prompt every request carries by the quote's own count (the template and the margin), so never room for output. */
export const REQUEST_FRAME_TOKENS = REQUEST_RULES.templateTokens + REQUEST_RULES.marginTokens;

/**
 * The most output a call on this route may ask for: the catalog's ceiling, and never more than the route's context leaves after
 * the request frame. A route whose output ceiling equals its context (for example 16,384 and 16,384) otherwise quoted its whole
 * window as output and could never open a turn (BILL2_PROVIDER_CAPACITY; Codex P2 on #2122). Admission, chatQuote and fusionQuote
 * all read it here, so a model the page shows as usable can open its smallest call. Below 1 when the context cannot hold a request.
 */
export function routeOutputCeiling(config: unknown, tag: string, contextTokens: number): number {
  return Math.min(routeOutputLimit(config, tag) ?? Infinity, contextTokens - REQUEST_FRAME_TOKENS);
}

/** Whether the route accepts tool definitions (a mentor turn offers its Skill and research tools on every call). */
export function routeTakesTools(config: unknown, tag: string): boolean {
  const endpoint = readReasoningConfig(config).catalog?.endpoints.find(item => item.tag === tag);
  return Boolean(endpoint?.supportedParameters.includes('tools'));
}

/**
 * The bound of the smallest call this model can make on this route with this reasoning: a one-word request (only the frame of
 * PROMPT_FRAME_TOKENS is priced) and the least output worth sending (minOutputTokens: a sentence or two plus what thinking may take
 * first). turn_call_begin refuses any call whose least output does not fit under U_fast (TURN_CALL_TOO_LARGE), so a model above it
 * could never answer; replaces the profile bound (#2113) that priced a whole profile's byte cap.
 */
export function smallestCallUsd(limits: OpenRouterLimits, reasoning: ReasoningPolicy | undefined, outputLimit: number): number {
  const body = JSON.stringify({ messages: [{ role: 'user', content: '.' }], ...frozenReasoningFields(reasoning) });
  const bound = actualCallBound(limits, body, outputLimit);
  return Number(bound.inBoundUsd) + bound.minOutput * Number(bound.outUsd);
}
