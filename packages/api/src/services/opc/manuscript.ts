/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { firstLoopHost, simulationAllowed, workVersionsOn } from '../firstLoopAccess';
import { readMembershipEntitlements } from '../membershipEntitlements';
import { assertCompareAllowed } from '../fusion/compareAdmission';
import { compareModelNames, compareOptions } from '../fusion/compareOptions';
import { snapshotHash, type CompareParts } from '../fusion/compareSnapshot';
import { COMPARE_MAX_MODELS, readFusionSettings } from '../fusion/settings';
import { changeCanvas, readCanvas, GrowthRefused, readGrowthPublications, readWorkCopy } from '../growth/store';
import { readAdmissionConfiguration } from '../turn/admission/admissionConfiguration';
import { readReplyLocale } from '../turn/agent/replyLanguage';
import { priceCompareColumns } from '../turn/compareQuote';
import { turnClients } from '../turn/db';
import { breakerTripped, fusionAdmission, fusionCoreSetting } from '../turn/fusionCalls';
import { fusionQuote } from '../turn/fusionQuote';
import { CORE_PATH_SETTING } from '../turn/settingKeys';
import { rowFor } from '../turn/settings/settingsRows';
import type { opcService } from './service';

const id = z.string().uuid();
const version = z.number().int().positive();
const receipt = z.string().regex(/^[a-f0-9]{64}$/);
export const manuscriptInput = z.object({
  businessId: id, workItemId: id, sourceContentId: id, expectedVersion: version, copyVersion: version,
  canvas: z.union([
    z.strictObject({ manifestRevision: version, previewHash: receipt }),
    z.strictObject({ manifestRevision: version, targetId: id, targetRevision: version }),
  ]).optional(),
  skill: z.enum(['opening', 'ending']), quick: z.enum(['question', 'action']), includeDescription: z.boolean(),
  modelIds: z.array(id).min(1).max(COMPARE_MAX_MODELS),
  step: z.discriminatedUnion('action', [
    z.object({ action: z.literal('quote') }).strict(),
    z.object({ action: z.literal('compare'), quote: receipt }).strict(),
    z.object({ action: z.literal('adopt'), quote: receipt, modelId: id, proposal: receipt, requestId: id }).strict(),
  ]),
}).strict();
type Input = z.infer<typeof manuscriptInput>;
type Opc = Pick<ReturnType<typeof opcService>, 'library' | 'contentManualSave'>;
type Work = {
  workItemId: string; sourceAvailable: boolean; sessionId: string; sourceVersionId: string;
  archived: boolean; deleted: boolean; publication: { status: string }; contentType: string;
  content: { kind: string; version: number; id: string; body: string; contentAvailable: boolean }[];
};
type Library = { businesses: { businessId: string; accounts: { items: Work[] }[] }[] };
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function deny(): never {
  throw new TRPCError({ code: 'FORBIDDEN', message: 'OPC_COMPARE_DENIED' });
}
function stale(): never {
  throw new TRPCError({ code: 'CONFLICT', message: 'OPC_COMPARE_STALE' });
}

// The isolated simulator has no Vercel runtime window. Use its seeded catalogue and the same
// membership limits. Every selected model still has to pass turn admission and exact pricing below.
export async function manuscriptOptions(admin: SupabaseClient, actor: string) {
  if (!await simulationAllowed(admin, actor)) deny();
  // Simulations never open a paid turn, so enforce turn_fusion_open's tier check here too.
  const plan = await readMembershipEntitlements(admin, actor);
  if (plan.level !== 'gold' || !plan.allowFusionCompare) deny();
  if (firstLoopHost() !== 'local') return compareOptions(admin, actor);
  const { compare } = await readFusionSettings(admin);
  if (!compare.enabled) deny();
  const names = await compareModelNames(admin, compare.allowedModelIds);
  const models = compare.allowedModelIds.filter(id => names[id]).map(id => ({ id, name: names[id]! }));
  const maxModels = Math.min(COMPARE_MAX_MODELS, plan.fusionCompareMaxModels, models.length);
  return { enabled: true as const, models, minModels: compare.minModels, maxModels,
    defaultModelIds: compare.defaultModelIds.filter(id => names[id]).slice(0, maxModels), usable: maxModels >= compare.minModels };
}

async function source(admin: SupabaseClient, actor: string, opc: Opc, input: Input) {
  const { businessId, workItemId } = input;
  const library: Library = await opc.library({ search: '', from: null, to: null });
  const item = library.businesses.find(b => b.businessId === businessId)?.accounts
    .flatMap(a => a.items).find(w => w.workItemId === workItemId);
  if (!item?.sourceAvailable || item.deleted || item.archived || !item.sessionId) deny();
  if (input.canvas) return canvasSource(admin, actor, input, input.canvas, item);
  if (item.publication.status !== 'unpublished') deny();
  const { copy } = await readWorkCopy(admin, actor, { businessId, workItemId }).catch(error => {
    if (error instanceof GrowthRefused && ['GROWTH_NOT_FOUND', 'GROWTH_WORK_DELETED', 'GROWTH_OFF'].includes(error.code)) deny();
    throw error;
  });
  if (!copy?.title || copy.version !== input.copyVersion) stale();
  const kind = item.contentType === 'video' ? 'script' : 'brief';
  const latest = item.content.filter(row => row.kind === kind).sort((a, b) => b.version - a.version)[0];
  if (!latest?.contentAvailable || latest.version !== input.expectedVersion || latest.id !== input.sourceContentId || !latest.body) stale();
  // A locked work may be older than the 200 publications in the summary.
  let cursor: string | null = null;
  do {
    const page = await readGrowthPublications(admin, actor, { businessId, cursor, limit: 100 });
    if (page.rows.some(row => row.workItemId === workItemId && !['failed', 'cancelled'].includes(row.state))) deny();
    cursor = page.nextCursor;
  } while (cursor);
  return { copy, item, kind, latest, apply: undefined };
}

// Read the exact saved scope again at quote, generation and adoption. The existing
// canvas RPC performs the final locked version check and idempotent write.
async function canvasSource(admin: SupabaseClient, actor: string, input: Input, scope: NonNullable<Input['canvas']>, item: Work) {
  if (!workVersionsOn()) deny();
  const { businessId, workItemId, expectedVersion, sourceContentId, copyVersion } = input;
  const data = await readCanvas(admin, actor, { businessId, workItemId });
  const { manifestRevision } = scope;
  if (data.view.manifestRevision !== manifestRevision) stale();
  const key = { businessId, workItemId, manifestRevision };
  if ('targetId' in scope) {
    const { targetId, targetRevision } = scope;
    const target = data.view.targets.find(t => t.targetId === targetId);
    const detail = data.details.find(d => d.targetId === targetId);
    if (!target || target.reason || target.basisReview || target.state === 'position' || target.state === 'locked'
      || target.state === 'unavailable' || !detail?.content || detail.content.outdated.length) deny();
    if (detail.selectedId !== sourceContentId || detail.targetRevision !== targetRevision ||
      target.version !== expectedVersion || copyVersion !== expectedVersion) stale();
    const { title, description, body } = detail.content;
    return { item, copy: { id: sourceContentId, title, description }, latest: { body }, kind: null,
      apply: (requestId: string, text: string) => changeCanvas(admin, actor, {
        ...key, requestId, op: 'save', action: detail.final ? 'fork' : 'edit', targetId, targetRevision,
        selectedId: sourceContentId, fields: { body: text },
      }) };
  }
  const shared = data.shared;
  if (!shared?.body || shared.needsRoot) deny();
  if (shared.previewHash !== scope.previewHash || shared.bodyId !== sourceContentId ||
    shared.bodyVersion !== expectedVersion || (shared.copyVersion ?? shared.bodyVersion) !== copyVersion) stale();
  return { item, copy: { id: shared.copyId, title: shared.title ?? data.title, description: shared.description ?? '' },
    latest: { body: shared.body }, kind: null,
    apply: (requestId: string, text: string) => changeCanvas(admin, actor, {
      ...key, requestId, op: 'shared', previewHash: scope.previewHash, fields: { body: text },
    }) };

}

// Explicitly simulated alternatives. Keep the original text intact and decline a column
// that would exceed the existing editor limit, without truncating it or losing its siblings.
function suggest(input: Input, body: string, topic: string, index: number, locale: CompareParts['replyLocale']) {
  const lead = locale === 'en' ? ['What comes first', 'Where would you start', 'What can you try', 'What would you change',
    'What needs a closer look', 'What might you miss', 'What makes a difference', 'What happens next']
    : ['先从哪里开始', '第一步怎么做', '最容易忽略什么', '怎样少走弯路', '哪一步值得多花时间', '新手该注意什么', '怎么判断做对了', '接下来试什么'];
  const action = locale === 'en' ? ['Start here', 'Try this today', 'Take a closer look', 'Try one small step',
    'Focus on one thing', 'Start with the basics', 'Give this a try', 'Make time for this']
    : ['先试试这一步', '今天就动手', '一起看个例子', '从一个小动作开始', '先做一件事', '从基础开始', '跟着做一次', '给自己留点时间'];
  const line = input.quick === 'question'
    ? locale === 'en' ? `${lead[index]} — ${topic}?` : `${topic}，${lead[index]}？`
    : `${action[index]} · ${topic}`;
  const text = (input.skill === 'opening' ? line + '\n' + body : body + '\n' + line).trim();
  return text.length > 20000 ? null : text;
}

export async function manuscriptCompare(admin: SupabaseClient, actor: string, opc: Opc, input: Input) {
  const { step, modelIds, businessId, workItemId, sourceContentId, expectedVersion, skill, quick, includeDescription } = input;
  const options = await manuscriptOptions(admin, actor);
  if (!options.enabled || !options.usable || !modelIds.every(id => options.models.some(m => m.id === id))) deny();
  const settings = await assertCompareAllowed(admin, actor, modelIds);
  const { copy, item, kind, latest, apply } = await source(admin, actor, opc, input);
  const admission = await fusionAdmission(turnClients(admin), actor).compare(item.sessionId, 0, [{ sourceVersionId: item.sourceVersionId }]);
  if (!admission.positioned || breakerTripped(admission.breaker, settings.breaker)) deny();
  const configuration = await readAdmissionConfiguration(admin);
  const core = fusionCoreSetting.safeParse(rowFor(configuration, CORE_PATH_SETTING).data?.value);
  if (!core.success || !core.data.enabled) deny();
  const replyLocale = await readReplyLocale(admin, actor);
  const topic = includeDescription && copy.description ? copy.description : copy.title;
  const parts: CompareParts = { question: JSON.stringify({ skill, quick, title: copy.title, body: latest.body,
    ...(includeDescription && { description: copy.description }) }), skill: null, replyLocale,
    history: [], workspace: [], references: [], positioningFallback: true };
  // No provider, price refresh, ledger or chat write. Only use the turn's offline price computation.
  const quotes = await Promise.all(modelIds.map(modelId => fusionQuote(admin, { configuration, modelId,
    phase: 'fusion_compare', outputTokens: settings.answerOutputTokens, key: '', deps: { refresh: false } })));
  const priced = priceCompareColumns({ quotes, parts, answerTokens: settings.answerOutputTokens, maxBudgetUsd: settings.maxBudgetUsd });
  if (priced.tooLarge.length || priced.overBudget || priced.columns.length !== modelIds.length
    || !Number.isSafeInteger(priced.credits) || priced.credits <= 0) deny();
  const columns = priced.columns.map(({ index, modelId, upperCredits }) => ({
    index, modelId, name: options.models.find(m => m.id === modelId)!.name, credits: upperCredits,
  }));
  const quote = hash([actor, businessId, workItemId, sourceContentId, copy.id, input.canvas, snapshotHash(parts), replyLocale, columns]);
  if (step.action === 'quote') return { state: 'quoted' as const, quote, credits: priced.credits, columns };
  if (step.quote !== quote) stale();
  const results = columns.map(column => {
    const text = suggest(input, latest.body, topic, column.index, replyLocale);
    return { ...column, text, proposal: hash([quote, column.modelId, text]) };
  });
  if (step.action === 'compare') return { state: 'compared' as const, results };
  const chosen = results.find(c => c.modelId === step.modelId && c.proposal === step.proposal);
  if (!chosen?.text) stale();
  if (apply) {
    await apply(step.requestId, chosen.text).catch(error => {
      if (error instanceof GrowthRefused && error.code !== 'GROWTH_UNAVAILABLE') stale();
      throw error;
    });
    return { state: 'applied' as const };
  }
  const saved = await opc.contentManualSave({ workItemId, kind, sourceContentId, expectedVersion, requestId: step.requestId,
    title: copy.title, status: 'final', body: chosen.text });
  const row = z.object({ id, version, title: z.string(), body: z.string(), status: z.literal('final') }).parse(saved);
  if (row.version !== expectedVersion + 1 || row.body !== chosen.text || row.title !== copy.title) stale();
  return { state: 'saved' as const, row };
}
