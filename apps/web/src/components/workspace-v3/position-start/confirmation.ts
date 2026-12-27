/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useRef } from 'react';
import { trpc } from '@/trpc/client';
import { stepConfirmationValues, visibleStep } from '@/components/opc/capture-state';
import { executeConfirmation, prepareConfirmation, upstreamVersions, type ConfirmationIo, type ConfirmRead } from '@/hooks/use-step-confirmation';
import { isDefiniteConfirmConflict } from '@/app/(zh-hans)/app/positioning/[draftId]/confirm-conflict';
import { isConfirmStepEnvelope } from '@/app/(zh-hans)/app/positioning/[draftId]/confirm-envelope';
import { usePositionEdits } from './edits';

type Step = { id: string; title: string; dependsOn?: string[] };
export type DraftData = ConfirmRead & {
  draftId: string; sessionId: string; conversationDeleted?: boolean;
  snapshot: { state: string; workflow: { steps: Step[] } };
};

function reviewValues(draft: DraftData, id: string) {
  const info = draft.information[id]!;
  const reviewed = visibleStep(info);
  const deferred = new Set(Object.keys(reviewed.values).filter(key => reviewed.values[key]?.status === 'deferred'));
  return { reviewed, ...stepConfirmationValues(info.schema, reviewed, deferred) };
}

/** Use exactly the workbench's three phases, with request identities retained only in this workspace. */
export function useConfirmStep(draft: DraftData, memoryKey: string, refresh: () => Promise<DraftData | null>,
  notify: (message: string) => void) {
  const information = trpc.opc.information.useMutation({ retry: false });
  const transition = trpc.workbench.execute.useMutation({ retry: false });
  const { confirmations, retain, edits } = usePositionEdits();
  const pending = confirmations.get(memoryKey);
  const lock = useRef(false);

  const confirm = async (step: Step) => {
    if (lock.current || edits.has(memoryKey) || pending?.running || (pending && pending.stepId !== step.id)) return;
    const info = draft.information[step.id];
    if (!info || !draft.projectId) return;
    const { reviewed, values, problems } = reviewValues(draft, step.id);
    if (!pending && (problems.length || step.dependsOn?.some(id => !draft.snapshot.steps[id]?.valid))) return;
    lock.current = true;
    notify('');
    let raw = pending?.raw ?? null;
    retain(memoryKey, { stepId: step.id, raw, running: true });
    let confirmed = false;
    const io: ConfirmationIo = {
      draftId: draft.draftId,
      storage: { getItem: () => raw, setItem: (_, value) => { raw = value; }, removeItem: () => { raw = null; } },
      refetch: async () => {
        const next = await refresh();
        if (!next || next.draftId !== draft.draftId || next.projectId !== draft.projectId || next.sessionId !== draft.sessionId
          || next.roundId !== draft.roundId || next.accountRevision || next.conversationDeleted || next.snapshot.state !== 'draft') {
          throw new Error('OPC_UNAVAILABLE');
        }
        return { data: next };
      },
      // This canvas requires an explicit save before review. There is no autosave queue.
      flush: async () => {}, pendingEdits: () => undefined, releaseEdits: () => {},
      writeInformation: input => information.mutateAsync(input),
      transition: input => transition.mutateAsync(input as Parameters<typeof transition.mutateAsync>[0]),
      onConfirmed: () => { confirmed = true; },
    };
    try {
      if (raw) {
        const request: unknown = JSON.parse(raw);
        if (!isConfirmStepEnvelope(request) || request.information.draftId !== draft.draftId || request.information.stepId !== step.id
          || request.save.roundId !== draft.roundId || request.save.projectId !== draft.projectId) throw new Error('OPC_INFORMATION_CONFLICT');
        await executeConfirmation(io, step, request);
      } else {
        const steps = draft.snapshot.workflow.steps;
        const upstream = upstreamVersions(steps, step.id, draft.snapshot.steps);
        const prepared = await prepareConfirmation(io, step, info, reviewed, values, upstream, steps);
        if ('changed' in prepared) {
          notify('资料已变化。请核对最新内容后再确认。');
          return;
        }
        await executeConfirmation(io, step, prepared.envelope);
      }
      notify(confirmed ? '这一步已确认。' : '还没有核对到确认结果，请重新检查这一步。');
    } catch (error) {
      if (isDefiniteConfirmConflict(error)) {
        raw = null;
        await refresh().catch(() => null);
      }
      notify(raw ? '没有收到确认结果。重试会继续上次的确认。' : '资料未能确认，请重新核对这一步。');
    } finally {
      retain(memoryKey, raw ? { stepId: step.id, raw, running: false } : undefined);
      lock.current = false;
    }
  };
  return { pending, confirm };
}
