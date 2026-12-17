/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { runRuntime } from './agent/runner';
import { assertRuntimeRequestCapacity } from './agent/context';
import { turnSession } from './history';
import { modelCall, type CallDeps } from './call';
import { openRouterRequestBody, type RequestContext } from './provider/providerRequest';
import type { ChatQuote } from './quote';
import { profileCopy } from './profileWriter';
import { organizerInstructions } from './mentorPrompt';

export const callPolicy = (q: ChatQuote) => ({ modelId: q.modelId, provider: 'openrouter', account: q.identity.account, model: q.model,
  protocol: 'openrouter-chat-v1' as const, providerLimits: q.providerLimits, upperUsd: q.upperUsd, outputLimit: q.outputLimit,
  inputLimit: q.inputLimit, automaticRetry: false, hiddenTools: false, lookupSupported: true });

type AuxiliaryCall = {
  catalog: ChatQuote;
  context: RequestContext;
  deps: CallDeps;
  gate: () => Promise<void>;
  input: string;
};

/** Single non-streamed exchange with its own frozen quote, no tools and no implicit session. */
export async function auxiliaryText(input: AuxiliaryCall, instructions: string, phase: 'attached_organizer' | 'ordinary') {
  const { catalog } = input;
  let failure: unknown, accepted = '';
  const keep = (error: unknown): never => { failure = error; throw error; };
  return runRuntime({ model: catalog.model, instructions, input: input.input, session: turnSession([]),
    maxOutputTokens: catalog.outputLimit, maxTurns: 1, reasoning: catalog.reasoning, tools: [], readSessionHistory: false,
    selectHistory: async (_items, incoming) => incoming,
    exchange: async (_sequence, body) => {
      const request = openRouterRequestBody(body, { context: input.context, policy: callPolicy(catalog) as never,
        phase, primaryDialogue: phase === 'ordinary' });
      assertRuntimeRequestCapacity(request, catalog.inputLimit);
      await input.gate().catch(keep);
      const writing = phase === 'ordinary';
      const response = await modelCall(input.deps, catalog, request, undefined,
        writing ? { acceptDraft: completion => Boolean(profileCopy(completion)) } : {}).catch(keep);
      // Only after a successful receipt (or a valid answer awaiting its final cost). An SDK formatting failure
      // after this point must not replace an already charged draft with a different answer.
      if (writing) accepted = profileCopy(JSON.parse(response));
      return response;
    } }).then(text => accepted || text).catch(error => {
    if (failure) throw failure;
    if (accepted) return accepted;
    throw error;
  });
}

export async function runOrganizer(input: AuxiliaryCall & { template: string | undefined; opening: boolean }): Promise<unknown> {
  const output = await auxiliaryText(input, organizerInstructions(input.template, input.opening), 'attached_organizer');
  try {
    const value: unknown = JSON.parse(output);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch { return null; }
}
