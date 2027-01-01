/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useRef } from 'react';
import { trpc } from '@/trpc/client';
import { stepBody, stepConfirmationValues, visibleStep } from '@/components/opc/capture-state';
import { upstreamVersions, type ConfirmRead } from '@/hooks/use-step-confirmation';
import { reportPositioningComplete } from '@/lib/analytics/events';
import { usePositionEdits } from './edits';

type Step = { id: string; title: string; dependsOn?: string[]; minLength?: number; maxLength?: number };
export type DraftData = ConfirmRead & {
  draftId: string; sessionId: string; moduleId: string; conversationDeleted?: boolean;
  snapshot: { state: string; workflow: { steps: Step[] } };
};

/** Freeze the review when editing starts. A focus refetch must never silently rebase a local edit. */
export function stepBaseline(draft: DraftData, id: string) {
  const info = draft.information[id]!;
  const state = draft.snapshot.steps[id]!;
  return {
    expectedVersion: state.version, expectedReviewVersion: state.reviewVersion,
    baseline: info.values ?? {}, updates: visibleStep(info).updates,
    upstream: upstreamVersions(draft.snapshot.workflow.steps, id, draft.snapshot.steps),
  };
}

export function useConfirmStep(draft: DraftData, memoryKey: string, refresh: () => Promise<DraftData | null>,
  notify: (message: string) => void, onEdit: () => void) {
  const mutation = trpc.opc.confirmStep.useMutation({ retry: false });
  const cache = trpc.useUtils().opc.read;
  const { confirmations, retain, edits, saved, remember } = usePositionEdits();
  const pending = confirmations.get(memoryKey);
  const lock = useRef(false);

  const confirm = async (step: Step) => {
    const edit = edits.get(memoryKey);
    const id = step.id;
    if (lock.current || pending?.running || (pending && pending.stepId !== id) || (edit && edit.stepId !== id)) return;
    const info = draft.information[id];
    if (!info || !draft.projectId || !draft.moduleId) {
      notify('未能核对定位草稿，请保留输入并重新加载。');
      return;
    }
    const reviewed = visibleStep(info, edit?.values);
    const deferred = new Set(Object.keys(reviewed.values).filter(key => reviewed.values[key]?.status === 'deferred'));
    const { values, problems } = stepConfirmationValues(info.schema, reviewed, deferred);
    if (!pending && (problems.length || step.dependsOn?.some(key => !draft.snapshot.steps[key]?.valid))) {
      notify('请补齐必填资料，并先确认前面的步骤。');
      return;
    }
    const body = stepBody(info.schema, pending?.input.values ?? values);
    const length = Array.from(body.replace(/\s/g, '')).length;
    if (!pending && step.minLength != null && length < step.minLength) {
      notify(`这一步的内容太短，请至少补充 ${step.minLength - length} 个字（不计空白）。`);
      return;
    }
    const fullLength = Array.from(body).length;
    if (!pending && step.maxLength != null && fullLength > step.maxLength) {
      notify(`这一步的内容太长，请至少精简 ${fullLength - step.maxLength} 个字符（含空白）。`);
      return;
    }
    const { draftId, sessionId, projectId, roundId, moduleId } = draft;
    const input = pending?.input ?? {
      ...(edit ?? stepBaseline(draft, id)), draftId, sessionId, projectId, roundId, moduleId,
      stepId: id, requestId: crypto.randomUUID(), values,
    };
    onEdit();
    lock.current = true;
    notify('');
    retain(memoryKey, { stepId: id, input, running: true });
    try {
      const result = await mutation.mutateAsync(input);
      if (!result.ok) {
        if (result.reason === 'changed') await refresh().catch(() => null);
        notify(result.reason === 'changed' ? '资料或依赖步骤已变化，请核对最新内容。你的输入已保留。'
          : result.reason === 'invalid' ? '请检查必填资料和暂缓原因。你的输入已保留。'
          : '当前无法修改这份草稿，请核对账号和权限。你的输入已保留。');
        retain(memoryKey);
        return;
      }
      const next = result.draft as DraftData;
      const state = next.snapshot.steps[id];
      if (next.draftId !== draftId || next.sessionId !== sessionId || next.projectId !== projectId || next.roundId !== roundId
        || next.accountRevision || next.conversationDeleted || next.snapshot.state !== 'draft'
        || !state?.valid || state.body !== body) throw new Error('OPC_UNAVAILABLE');

      // Do not let a slow focus read overwrite the transaction, or the transaction overwrite a newer read.
      await cache.cancel({ draftId });
      const current = cache.getData({ draftId }) as DraftData | undefined;
      if (current && (current.roundId !== roundId || current.sessionId !== sessionId || current.conversationDeleted
        || current.snapshot.state !== 'draft' || Object.entries(current.snapshot.steps).some(([key, item]) =>
          item.version > next.snapshot.steps[key]!.version || item.reviewVersion > next.snapshot.steps[key]!.reviewVersion))) {
        retain(memoryKey);
        notify('资料已再次变化，请核对最新内容。');
        return;
      }
      cache.setData({ draftId }, result.draft);
      if (edit) saved(memoryKey, edit.requestId);
      retain(memoryKey);
      notify('这一步已确认。');
      if (Object.values(next.snapshot.steps).every(item => item.valid)) {
        remember(memoryKey, '');
        reportPositioningComplete();
      }
      return true;
    } catch {
      retain(memoryKey, { stepId: id, input, running: false });
      notify('没有收到确认结果。输入已保留，重试会继续上次的确认。');
    } finally {
      lock.current = false;
    }
  };
  return { pending, confirm };
}
