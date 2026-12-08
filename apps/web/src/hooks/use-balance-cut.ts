/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';
import { useCallback, useRef, useState } from 'react';
import type { ChatNotice } from '@/components/chat/ChatInlineNotice';
import { balanceCutNotice, continueMode, cutReplyTurn } from '@/lib/balance-cut';
import { useCreditsBalance } from './use-credits';

/** BILL-ACTUAL: one conversation's cut reply, and what its "充值后继续" does with the balance as it is now. */
export function useBalanceCut(view: Parameters<typeof cutReplyTurn>[0]) {
  const { credits } = useCreditsBalance();
  const seen = useRef<number | null>(null);
  const [shortAt, setShortAt] = useState<number | null>(null);
  const [deniedTurn, setDeniedTurn] = useState<number | null>(null);
  const found = cutReplyTurn(view, seen.current);
  if (found !== null) seen.current = found;
  const turnId = found === deniedTurn ? null : found;
  /** The server answered a continuation of `cut` with `code` and wrote no reply. */
  const refused = useCallback((code: string, cut: number) => {
    if (code === 'TURN_INSUFFICIENT_CREDITS') setShortAt(credits);
    if (code === 'TURN_CONTINUE_DENIED') setDeniedTurn(cut);
  }, [credits]);
  const notice = (locked: boolean, onContinue: (cut: number) => void): ChatNotice | null =>
    turnId === null ? null
      : balanceCutNotice({ turnId, mode: continueMode(credits, shortAt), locked, onContinue: () => onContinue(turnId) });
  return { turnId, notice, refused };
}
