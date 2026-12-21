/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { WorkspaceFrame } from '@/components/opc/workspace-frame';
import { trpc } from '@/trpc/client';
import { topicConsentNotice } from '../topic-consent';
import { ReadonlyDraftView, retryUnlessMissing } from '../readonly-draft-view';

// A link alone never starts a paid turn. Reuse one creation request on retries, including after a reload.
export function NewTopic({ draftId }: { draftId: string }) {
  const read = trpc.opc.read.useQuery({ draftId }, { retry: retryUnlessMissing });
  const bind = trpc.opc.consentTopicWorkspace.useMutation();
  const utils = trpc.useUtils(), router = useRouter();
  const busy = useRef(false);
  const [error, setError] = useState('');
  const report = read.data?.report;
  if (read.data?.conversationDeleted) return <ReadonlyDraftView draftId={draftId} draft={read.data}/>;
  async function start() {
    if (busy.current || !report?.available || !report.id) return;
    busy.current = true;
    setError('');
    try {
      const key = 'opc-topic-create:' + draftId + ':' + report.id;
      const createId = sessionStorage.getItem(key) ?? crypto.randomUUID();
      sessionStorage.setItem(key, createId);
      const accepted = await bind.mutateAsync({ draftId, sourceVersionId: report.id, createId });
      if (!accepted.bound || !accepted.sessionId || accepted.sourceVersionId !== report.id) throw new Error('OPC_TOPIC_SOURCE_CHANGED');
      sessionStorage.removeItem(key);
      void utils.opc.list.invalidate();
      void utils.opc.topicWorkspace.invalidate({ draftId });
      router.replace('/app/positioning/' + draftId + '/topics?session=' + accepted.sessionId);
    } catch (cause) {
      busy.current = false;
      setError(topicConsentNotice(cause));
    }
  }
  return <WorkspaceFrame area="topics" activeTopicId="">
    <main className="mx-auto w-full max-w-xl p-6">
      <h1 className="text-lg font-semibold">新建选题对话</h1>
      <p className="mt-3">沿用这份正式定位和选题方法，单独讨论一组选题。其他对话和已采用的内容都会保留。</p>
      <p className="mt-3 text-sm">点击开始后，AI 会生成首轮选题，按实际用量扣积分。</p>
      {!read.isLoading && !report?.available && <p role="status">请先确认正式定位。</p>}
      {error && <p role="alert">{error}</p>}
      <div className="mt-5 flex items-center gap-4">
        <Button disabled={!report?.available || bind.isPending} onClick={start}>开始选题对话</Button>
        <Link href={'/app/positioning/' + draftId}>返回定位</Link>
      </div>
    </main>
  </WorkspaceFrame>;
}
