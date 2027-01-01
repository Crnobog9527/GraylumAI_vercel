/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ChatDeps } from './chat';
import type { ConfigurationRows } from './admission/admissionConfiguration';
import type { SettingsRead } from './admission/newWorkGate';
import { readPurposeBudgets } from './settings/purposeBudgets';
import { serverChatModel } from './agent/serverChatModel';
import { chatQuote, QuoteError } from './quote';
import { RESEARCH_INPUT_BYTES } from './tools/plan';

/** The purpose budgets and the quote of one call (see runChatTurn). A budget that cannot be read is `failed` (thrown there, as it
 * always was); a refusal of the quote is the code to send. It never rejects, so a request that stopped earlier leaves nothing behind. */
export async function quoteTurn(deps: ChatDeps, from: { admin: SupabaseClient; configuration: Promise<ConfigurationRows>; settings: SettingsRead;
  images: unknown }): Promise<{ failed: unknown } | { refused: string } | { interactiveBytes: number; quote: Awaited<ReturnType<typeof chatQuote>> }> {
  try {
    const budgets = await readPurposeBudgets(from.admin, from.configuration);
    const interactiveBytes = budgets?.interactive.inputBytes ?? 90000;
    try {
      // With tools the quote allows the research ceiling; the turn narrows it again unless research is usable (V2-6).
      const quote = await chatQuote(from.admin, { configuration: await from.configuration, modelId: serverChatModel(from.settings),
        inputBytes: deps.tools ? Math.max(interactiveBytes, RESEARCH_INPUT_BYTES) : interactiveBytes, deps: deps.pricing,
        ...(from.images ? { image: true } : {}) });
      return { interactiveBytes, quote };
    } catch (error) {
      // A known refusal code (quote, reasoning, price snapshot) is passed on; anything else stays generic.
      const message = error instanceof Error ? error.message : '';
      return { refused: error instanceof QuoteError ? error.code : /^[A-Z][A-Z0-9_]{2,63}$/.test(message) ? message
        : 'TURN_QUOTE_UNAVAILABLE' };
    }
  } catch (failed) { return { failed }; }
}
