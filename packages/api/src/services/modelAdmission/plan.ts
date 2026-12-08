/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createHash } from 'node:crypto';
import { openRouterRequestBody } from '../turn/provider/providerRequest';
import { freezePromptCache } from '../turn/provider/promptCache';
import { frozenReasoningFields, type ReasoningPolicy } from '../turn/admission/reasoningPolicy';
import { openRouterBound, openRouterCallBound, type OpenRouterLimits } from '../turn/provider/openRouterPolicy';
import { decimal } from '../turn/provider/decimal';
import { PAYG_PROFILE_MAX_BYTES } from '../turn/admission/paygHostPolicy';

/*
 * MODEL-ADMIT (Owner 2026-12-08): the #665 sampling matrix (scripts/payg-profile/sampling.ts, r4–r9), rebuilt for one model on
 * one route so the administrator can run it from the admin page. The samples are the same: per reasoning setting two
 * output-stress calls that must stop at the output limit; 5 categories × 3 size bands × 4 variants = 60 matrix calls; 64/96/128
 * messages × short/long × 2 = 12 message-stress calls. Request bodies are rebuilt from the plan when sent (they are deterministic)
 * and must hash to the planned value, so the run state stores no request text.
 */
export const MATRIX_OUTPUT = 1024;
export const STRESS_OUTPUT = 2048;
/** Template and margin tokens of every profile; T = B + both. */
const TEMPLATE_AND_MARGIN = 8192;
const MAX_MESSAGES = 128;
const MAX_SCHEMA_BYTES = 16384;

export type Route = { model: string; limits: OpenRouterLimits; providerName: string };
export type SampleKind = 'output' | 'matrix' | 'messages';
const categories = ['chinese', 'english', 'code', 'json', 'tools'] as const;
type Category = typeof categories[number];
export type PlannedSample = {
  id: string; kind: SampleKind; category: Category; band: string; variant: number; target: number; O: number;
  reasoning: ReasoningPolicy; messageCount?: number; neutralJson: boolean;
  B: number; T: number; messages: number; tools: number; schemaBytes: number; upperUsd: string; requestHash: string;
};
export type AdmissionPlan = { samples: PlannedSample[]; upperUsd: string; manifestHash: string };

const hash = (text: string) => createHash('sha256').update(text).digest('hex');
export const money = (n: bigint) => `${n / 1000000000000n}.${String(n % 1000000000000n).padStart(12, '0')}`;
const text: Record<Category, string> = {
  chinese: '中文材料：标点，。！？🙂；é与é。比较观点并保留不确定性。\n',
  english: 'Compare antidisestablishmentarianism with 12345678901234567890 and explain uncertainty.\n',
  code: 'const id_7f90a = {path: "C:\\synthetic\\data", escape: "\\n", unicode: "λ"};\n',
  json: '{"nested":{"value":"\\u4e2d","array":[1,{"label":"synthetic"}]}}\n',
  tools: 'Source record: synthetic finding with provenance and uncertainty; no external tool execution.\n',
};
const OUTPUT_INSTRUCTION = 'Write numbered rows 000001 through 010000 inclusive. One row per line: '
  + '"000001 | item 000001 | quantity 17 | color blue | status available". '
  + 'Increment both row numbers. Produce every row explicitly; do not summarize, use ellipses, or add a conclusion. '
  + 'Do not stop early. Start row 000001 immediately and continue until the output limit stops generation. ';

function sized(seed: string, bytes: number) {
  const count = Math.floor(bytes / Buffer.byteLength(seed));
  let rest = bytes - count * Buffer.byteLength(seed), tail = '';
  for (const character of seed) {
    const n = Buffer.byteLength(character);
    if (n > rest) break;
    tail += character;
    rest -= n;
  }
  return seed.repeat(count) + tail + 'x'.repeat(rest);
}

/** The frozen call policy a sample is sent under: the route's own limits and an upper bound for its output. */
export function samplePolicy(route: Route, O: number) {
  return { modelId: '10000000-0000-4000-8000-000000000001', model: route.model, provider: 'openrouter', account: 'model-admission',
    protocol: 'openrouter-chat-v1' as const, providerLimits: route.limits, upperUsd: openRouterBound(route.limits, O).upperUsd,
    inputLimit: PAYG_PROFILE_MAX_BYTES, outputLimit: O, automaticRetry: false as const, hiddenTools: false as const,
    lookupSupported: true };
}

type Spec = Pick<PlannedSample, 'kind' | 'category' | 'target' | 'variant' | 'O' | 'reasoning' | 'messageCount' | 'neutralJson'>;

/** One sample's exact request body (the #665 builder): the size search runs on the final, normalized, cache-marked wire. */
export function requestBody(route: Route, spec: Spec): string {
  const { category, target, variant, O, reasoning, messageCount, neutralJson } = spec;
  const outputStress = spec.kind === 'output';
  const instructions = outputStress ? OUTPUT_INSTRUCTION : target > 4096
    ? sized('Analyze the following synthetic dataset. Preserve its provenance.\n', 8192)
    : 'Analyze the following synthetic dataset. Preserve provenance and uncertainty.';
  const promptCache = freezePromptCache({ real: true, role: 'skill', model: route.model,
    cacheWriteUsdPerMillion: route.limits.cacheWriteUsdPerMillion, instructions, skillChars: instructions.length });
  const toolSample = category === 'tools';
  const parameters = { type: 'object', additionalProperties: false,
    properties: { query: { type: 'string', description: 'Find the requested synthetic record.' } } };
  if (toolSample && target > 4096) {
    const base = Buffer.byteLength(JSON.stringify(parameters));
    parameters.properties.query.description += sized('Record description and retrieval constraints. ', MAX_SCHEMA_BYTES - base);
  }
  const messages: Array<Record<string, unknown>> = [{ role: 'system', content: instructions }];
  if (messageCount) {
    for (let n = 0; n < messageCount - 2; n++) messages.push({ role: n % 2 ? 'assistant' : 'user', content: 'Synthetic history.' });
  } else if (toolSample && target > 4096) {
    // Ten complete serial call/result/assistant chains + system + final user = 32.
    for (let n = 0; n < 10; n++) messages.push(
      { role: 'assistant', content: null,
        tool_calls: [{ id: `synthetic-${n}`, type: 'function', function: { name: 'read_source', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: `synthetic-${n}`, content: 'Synthetic source record.' },
      { role: 'assistant', content: 'Recorded source and uncertainty.' });
  }
  messages.push({ role: 'user', content: `Variant ${variant}. ` });
  const policy = samplePolicy(route, O);
  const serialize = (input: string) => {
    let data = input;
    if (messageCount) {
      // The long payload is spread across every history message; ASCII keeps the wire sizes exact.
      const each = Math.floor(data.length / (messageCount - 2));
      for (let n = 1; n < messages.length - 1; n++) messages[n]!.content = `Record ${n}: ${data.slice((n - 1) * each, n * each)}`;
      data = data.slice(each * (messageCount - 2));
    }
    messages[messages.length - 1]!.content = `Category ${category}; variant ${variant}. ${outputStress ? OUTPUT_INSTRUCTION : ''}${data}`;
    const tools = toolSample
      ? { tools: [{ type: 'function', function: { name: 'read_source', description: 'Read a synthetic owned record', parameters } }] } : {};
    return openRouterRequestBody(JSON.stringify({ model: route.model, messages, store: false, max_tokens: O,
      ...frozenReasoningFields(reasoning), ...tools }),
    { context: { providerRequestFormat: 'serial-tools-v6-reasoning', tools: toolSample ? ['read_source'] : [],
      workspaceContext: toolSample, network: 'deny', reasoning, promptCache } as never,
    policy: policy as never, phase: 'skill', primaryDialogue: true });
  };
  const base = serialize('');
  if (target === 0) return base;
  if (Buffer.byteLength(base) > target) throw new Error('MODEL_ADMISSION_SAMPLE_BASE_TOO_LARGE');
  const seed = messageCount ? 'Synthetic record 0123456789. '
    : neutralJson ? '{"sku":1001,"quantity":17,"price":24,"name":"notebook"}\n' : text[category];
  let low = 0, high = target;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (Buffer.byteLength(serialize(sized(seed, mid))) <= target) low = mid; else high = mid - 1;
  }
  const data = sized(seed, low), body = serialize(data);
  return serialize(data + 'x'.repeat(target - Buffer.byteLength(body)));
}

/** The plan for one route: every reasoning setting the model uses gets its own output-stress pair; the matrix and message
 * stress run once with `matrixReasoning`. Throws MODEL_ADMISSION_SAMPLE_TOO_LARGE when a body breaks the profile limits. */
export function createAdmissionPlan(route: Route, reasoning: readonly ReasoningPolicy[], matrixReasoning: ReasoningPolicy)
  : AdmissionPlan {
  const samples: PlannedSample[] = [];
  const add = (spec: Spec, band: string) => {
    const body = requestBody(route, spec);
    const B = Buffer.byteLength(body), T = B + TEMPLATE_AND_MARGIN, parsed = JSON.parse(body);
    const tools = (parsed.tools ?? []) as Array<{ function: { parameters: unknown } }>;
    const schemaBytes = tools.reduce((n, t) => n + Buffer.byteLength(JSON.stringify(t.function.parameters)), 0);
    if (B > PAYG_PROFILE_MAX_BYTES || parsed.messages.length > MAX_MESSAGES || schemaBytes > MAX_SCHEMA_BYTES)
      throw new Error('MODEL_ADMISSION_SAMPLE_TOO_LARGE');
    const id = `${spec.kind}:${spec.category}:${band}:${spec.variant}`;
    samples.push({ ...spec, id, band, B, T, messages: parsed.messages.length, tools: tools.length, schemaBytes,
      upperUsd: openRouterCallBound(route.limits, spec.O, T).upperUsd, requestHash: hash(body) });
  };
  reasoning.forEach((policy, index) => {
    for (let v = 0; v < 2; v++) add({ kind: 'output', category: v ? 'code' : 'chinese', target: 4096, variant: index * 2 + v,
      O: STRESS_OUTPUT, reasoning: policy, neutralJson: false }, 'output-stress');
  });
  for (const category of categories) for (const [band, maximum] of [['small', 4096], ['medium', 32768], ['large', 196608]] as const)
    for (let variant = 0; variant < 4; variant++) add({ kind: 'matrix', category, variant, O: MATRIX_OUTPUT, reasoning: matrixReasoning,
      target: band === 'small' && variant === 0 ? 0 : variant === 3 ? maximum : Math.floor(maximum * (0.91 + variant * 0.025)),
      neutralJson: category === 'json' && band === 'large' }, band);
  for (const count of [64, 96, 128]) for (const length of ['short', 'long']) for (let v = 0; v < 2; v++)
    add({ kind: 'messages', category: 'english', variant: v, O: MATRIX_OUTPUT, reasoning: matrixReasoning, messageCount: count,
      target: length === 'short' ? 16384 : 180000, neutralJson: false }, `${length}-${count}`);
  const upper = samples.reduce((n, s) => n + decimal(s.upperUsd), 0n);
  const manifest = { version: 'model-admit-v1', model: route.model, limits: route.limits, providerName: route.providerName, samples };
  return { samples, upperUsd: money(upper), manifestHash: hash(JSON.stringify(manifest)) };
}
