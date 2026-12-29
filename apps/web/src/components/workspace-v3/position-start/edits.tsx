/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { inferRouterInputs } from '@trpc/server';
import type { AppRouter } from '@repo/api/src/root';
import { trpc } from '@/trpc/client';
import { protectPositionDraft } from '@/lib/sign-out';
import { temporaryFailure } from '../account-reads';
import type { DraftData } from './confirmation';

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

/** One application visit, above the tab keys and query error boundaries. No field text is persisted in the browser. */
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
  return <Context.Provider value={{ selections, selectDraft, edits, change, saved, confirmations, retain, originals, remember }}>
    {!!(edits.size || confirmations.size || originals.size) && <PositionWarnings />}
    {children}
  </Context.Provider>;
}

export function usePositionEdits() {
  const memory = useContext(Context);
  if (!memory) throw new Error('PositionEdits missing');
  return memory;
}

// Observe only data already loaded by the workspace. Keep it available across routes without starting reads.
const cached = { enabled: false } as const;
function refused(query: { isError: boolean; error: unknown }) {
  return query.isError && !temporaryFailure(query.error);
}

function PositionWarnings() {
  const access = trpc.workspaceV3.access.useQuery(undefined, cached);
  const profile = trpc.user.getUserProfile.useQuery(undefined, cached);
  const list = trpc.opc.businesses.useQuery(undefined, cached);
  const { edits, originals, confirmations } = usePositionEdits();
  const actor = profile.data?.id;
  if (!actor || !access.data?.enabled || refused(access) || refused(profile) || refused(list)) return null;
  return list.data?.flatMap(({ businessId, isArchived, drafts }) => isArchived ? [] : drafts.map(draft => {
    const key = editKey(actor, { ...draft, businessId });
    const pending = confirmations.has(key) || !!originals.get(key)?.trim();
    if (!edits.has(key) && !pending) return null;
    return <DraftWarning key={key} {...draft} edit={edits.get(key)} pending={pending} />;
  }));
}

function DraftWarning({ draftId, sessionId, roundId, edit, pending }: Omit<Identity, 'businessId'> & {
  edit?: Edit; pending: boolean;
}) {
  const read = trpc.opc.read.useQuery({ draftId }, cached);
  const draft = read.data as DraftData | undefined;
  const values = edit && draft?.information[edit.stepId]?.values;
  const changed = edit && Object.entries(edit.values).some(([id, field]) => field.value !== (values?.[id]?.value ?? ''));
  const warn = !refused(read) && draft?.draftId === draftId && draft.sessionId === sessionId && draft.roundId === roundId
    && draft.snapshot.state === 'draft' && !draft.accountRevision && !draft.conversationDeleted && (pending || changed);
  useEffect(() => {
    if (warn) return protectPositionDraft();
  }, [warn]);
  return null;
}
