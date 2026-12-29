/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { inferRouterInputs } from '@trpc/server';
import type { AppRouter } from '@repo/api/src/root';

type Identity = { businessId: string; draftId: string; sessionId: string; roundId: string };
export function editKey(actor: string, { businessId, draftId, sessionId, roundId }: Identity) {
  return JSON.stringify([actor, businessId, draftId, sessionId, roundId]);
}

type StepInput = inferRouterInputs<AppRouter>['opc']['confirmStep'];
type Edit = Omit<StepInput, 'draftId' | 'projectId' | 'sessionId' | 'roundId' | 'moduleId'>;
type Confirmation = { stepId: string; running: boolean; input: StepInput };
type Memory = {
  selections: ReadonlyMap<string, string>;
  selectDraft: (scope: string, draftId: string) => void;
  originals: ReadonlyMap<string, string>;
  remember: (key: string, text: string) => void;
  confirmations: ReadonlyMap<string, Confirmation>;
  retain: (key: string, request?: Confirmation) => void;
  edits: ReadonlyMap<string, Edit>;
  change: (key: string, edit: Edit) => void;
  saved: (key: string, requestId: string) => void;
};
const Context = createContext<Memory | null>(null);

/** One workspace visit, above the tab keys and query error boundaries. No field text is persisted in the browser. */
export function PositionEdits({ children }: { children: ReactNode }) {
  // The selected draft must outlive tab changes and the request that temporarily pins it.
  const [selections, setSelections] = useState(() => new Map<string, string>());
  const selectDraft = (scope: string, draftId: string) => setSelections(current => new Map(current).set(scope, draftId));
  const [originals, setOriginals] = useState(() => new Map<string, string>());
  const remember = (key: string, text: string) => setOriginals(current => {
    const next = new Map(current);
    if (text) next.set(key, text);
    else next.delete(key);
    return next;
  });
  const [edits, update] = useState(() => new Map<string, Edit>());
  const [confirmations, setConfirmations] = useState(() => new Map<string, Confirmation>());
  const retain = (key: string, request?: Confirmation) => setConfirmations(current => {
    const next = new Map(current);
    if (request) next.set(key, request);
    else next.delete(key);
    return next;
  });
  const change = (key: string, edit: Edit) => update(current => new Map(current).set(key, edit));
  const saved = (key: string, requestId: string) => update(current => {
    // An older save may finish after the form was reopened and edited again.
    if (current.get(key)?.requestId !== requestId) return current;
    const next = new Map(current);
    next.delete(key);
    return next;
  });
  useEffect(() => {
    if (!edits.size && !confirmations.size && !originals.size) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [edits.size, confirmations.size, originals.size]);
  return <Context.Provider value={{ selections, selectDraft, edits, change, saved, confirmations, retain, originals, remember }}>
    {children}
  </Context.Provider>;
}

export function usePositionEdits() {
  const memory = useContext(Context);
  if (!memory) throw new Error('PositionEdits missing');
  return memory;
}
