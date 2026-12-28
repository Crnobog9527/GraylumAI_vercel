/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { reportBodyText } from '../../shared/reportData';
import { workbenchService } from '../artifacts/workbench';
import { positionsOn, simulationAllowed, simulationRegistration } from '../firstLoopAccess';
import { readMembershipEntitlements } from '../membershipEntitlements';
import { listBusinesses } from '../opc/businessArchive';
import { adoptionChoices, adoptionSections, applyChoices, sectionTexts } from './reviewAdoption';
import { readFusionSettings } from './settings';

const uuid = z.string().uuid();
export const historyInput = z.object({ businessId: uuid }).strict();
const target = historyInput.extend({ draftId: uuid, roundId: uuid });
const receipt = z.string().regex(/^[a-f0-9]{64}$/);
export const reportInput = target.extend({ reviewId: receipt.optional() });
export const startInput = target.extend({ versionId: uuid, acceptedCredits: z.number().int().positive(), maxRounds: z.number().int() });
export const composeInput = target.extend({ reviewId: receipt, choices: adoptionChoices.length(2) });
type Target = z.infer<typeof target>;

function deny(): never {
  throw new TRPCError({ code: 'FORBIDDEN', message: 'REPORT_UNAVAILABLE' });
}

// A simulation uses the same immutable sections and all-or-nothing choice validation as Fusion.
// No model, ledger, review row or formal revision is opened. The same receipt replays the same two edits.
function simulate(raw: string) {
  const body = reportBodyText(raw);
  const sections = Array.from(body.matchAll(/^##[ \t]+([^\r\n]+)/gm), match => match[1]!.trim());
  if (new Set(sections).size !== sections.length) return null;
  const selected = sectionTexts(body, sections).chapters.filter(c => c.body.trim() && c.section.length <= 200).slice(0, 2);
  if (selected.length < 2) return null;
  const suggestions = [
    { note: '把受众说具体，方便判断选题是否适合他们。', line: '先写下一个目标读者最常问的问题，再用一个真实场景回答。' },
    { note: '加一个可复盘的动作，便于决定下一条怎么改。', line: '发布后记下评论里反复出现的问题，下一条只挑一个展开。' },
  ];
  let index = 0;
  const revisedBody = body.replace(/^##[ \t]+[^\r\n]+/gm, heading => {
    const name = heading.slice(2).trim();
    return name === selected[index]?.section ? heading + '\n' + suggestions[index++]!.line + '\n' : heading;
  });
  const changedSections = selected.map(row => row.section);
  const plan = adoptionSections({ originalBody: body, revisedBody, sections, changedSections,
    changeNotes: [], frozen: {}, revisedSteps: {} });
  const opinions = plan.filter(row => row.changed).map(({ section, original, revised }, i) =>
    ({ section, original, revised, note: suggestions[i]!.note }));
  return { plan, opinions, revisedBody };
}

export function workspaceReview(admin: SupabaseClient, user: SupabaseClient, actor: string) {
  const bench = workbenchService(user, admin, actor);
  async function brand(businessId: string) {
    if (!await simulationAllowed(admin, actor)) deny();
    const business = (await listBusinesses(admin, actor)).find(b => b.businessId === businessId && !b.isArchived);
    if (!business) deny();
    return business;
  }
  async function projection(draftId?: string) {
    const { data, error } = await admin.rpc('opc_query', { p_actor_id: actor, p_draft_id: draftId ?? null });
    if (error?.code === '42501' || error?.message === 'OPC_DENIED') deny();
    if (error || !data) throw new Error('OPC_UNAVAILABLE');
    return data;
  }

  type Draft = { draftId: string; projectId: string };
  type Account = { projectId: string; platform: string; sourceVersionId: string | null };
  async function scope(draft: Draft, shared: string | null, accounts: () => Promise<Account[]>) {
    const access = await projection(draft.draftId);
    if (access.draftId !== draft.draftId || access.projectId !== draft.projectId || access.conversationDeleted !== false) deny();
    const binding = access.accountRevision;
    const account = binding && (await accounts()).find(item => item.projectId === binding.accountProjectId);
    if (binding && !account) deny();
    return { platform: (account?.platform ?? null) as string | null,
      active: account ? account.sourceVersionId : shared, round: access.roundId, latest: access.report };
  }

  function inaccessible(error: unknown) {
    return error instanceof Error && ['ARTIFACT_DENIED', 'CONTENT_ERASED', 'REPORT_UNAVAILABLE'].includes(error.message);
  }

  async function history({ businessId }: z.infer<typeof historyInput>) {
    const business = await brand(businessId);
    let list: Promise<Account[]> | undefined;
    const accounts = () => list ??= projection().then(data => data.accounts);
    const rows = [];
    for (const draft of business.drafts) {
      try {
        const rounds = await bench.rounds(draft.projectId);
        const { platform, active, round, latest } = await scope(draft, business.currentSourceVersionId, accounts);
        // The ordinal restarts for each positioning. Only an exact version id establishes current use.
        const known = round && latest?.available && latest.sourceAvailable === true && latest.id === active;
        for (const item of rounds) {
          if (item.state !== 'published' || !item.version) continue;
          let current = known && round === item.roundId;
          if (!known && active) {
            try {
              const saved = await bench.report(draft.projectId, item.roundId);
              if (!saved.available || saved.sourceAvailable !== true) continue;
              current = saved.id === active;
            } catch (error) {
              if (inaccessible(error)) continue;
              throw error;
            }
          }
          rows.push({ draftId: draft.draftId, roundId: item.roundId, version: item.version,
            createdAt: item.createdAt, platform, current: Boolean(current) });
        }
      } catch (error) {
        if (!inaccessible(error)) throw error;
      }
    }
    return { actor, rows: rows.sort((a, b) => Number(b.current) - Number(a.current)
      || Number(!!a.platform) - Number(!!b.platform) || Date.parse(b.createdAt) - Date.parse(a.createdAt)) };
  }

  async function load({ businessId, draftId, roundId }: Target) {
    const business = await brand(businessId);
    const draft = business.drafts.find(d => d.draftId === draftId);
    if (!draft) deny();
    const { platform, active } = await scope(draft, business.currentSourceVersionId, async () => (await projection()).accounts);
    const saved = await bench.report(draft.projectId, roundId).catch(error => {
      if (inaccessible(error)) deny();
      throw error;
    });
    if (!saved.available || saved.sourceAvailable !== true || !saved.id || !saved.report) deny();
    const strategy = saved.report.generatedReport?.data;
    const body = saved.report.generatedReport?.body ??
      saved.report.sections.map(s => '## ' + s.title + '\n' + s.body).join('\n\n');
    if (!reportBodyText(body).trim()) deny();
    const member = await readMembershipEntitlements(admin, actor);
    if (member.level !== 'pro' && member.level !== 'gold') deny();
    const review = member.level === 'gold' && member.allowFusionReview ? await readFusionSettings(admin).then(s => s.review, () => null) : null;
    const id = createHash('sha256').update(JSON.stringify(['sim-v1', actor, businessId, draftId, roundId, saved.id, body])).digest('hex');
    // A refresh can lose the acknowledgement. Replaying the confirmed offer still requires its exact version and terms.
    const quote = review?.enabled ? {
      credits: review.fixedPriceCredits, maxRounds: review.maxRounds,
      requestId: createHash('sha256').update(JSON.stringify([id, review.fixedPriceCredits, review.maxRounds])).digest('hex'),
    } : null;
    // The draft's latest workflow may differ from the selected historical round.
    const canRestore = positionsOn() && platform === null && saved.id !== active &&
      await bench.read(draft.projectId, roundId).then(s => s.workflow.id !== simulationRegistration, () => false);
    const document = { actor, draftId, roundId, versionId: saved.id, current: saved.id === active, platform, body, strategy, quote,
      canRestore };
    return { document, id };
  }

  async function start(input: z.infer<typeof startInput>) {
    const { document: { versionId, quote }, id } = await load(input);
    if (!quote) deny();
    if (versionId !== input.versionId || input.acceptedCredits !== quote.credits || input.maxRounds !== quote.maxRounds) {
      throw new TRPCError({ code: 'CONFLICT', message: 'FUSION_REVIEW_ESTIMATE_CHANGED' });
    }
    return { reviewId: id };
  }

  async function read(input: z.infer<typeof reportInput>) {
    const { document, id } = await load(input);
    if (!input.reviewId) return { ...document, result: null };
    if (!document.quote || (input.reviewId !== id && input.reviewId !== document.quote.requestId)) deny();
    const result = simulate(document.body);
    return { ...document, result: result ? { state: 'completed' as const, reviewId: id, opinions: result.opinions }
      : { state: 'failed' as const } };
  }

  async function compose(input: z.infer<typeof composeInput>) {
    const { document, id } = await load(input);
    if (!document.quote || input.reviewId !== id) deny();
    const result = simulate(document.body);
    if (!result) deny();
    const merged = applyChoices({ originalBody: document.body, ...result, choices: input.choices });
    return { body: merged.body, adopted: merged.adopted, strategy: document.strategy };
  }
  return { history, read, start, compose };
}
