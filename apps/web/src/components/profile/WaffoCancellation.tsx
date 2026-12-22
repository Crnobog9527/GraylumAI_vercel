/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { trpc } from '@/trpc/client';

export function WaffoCancellation({ subscriptionId, level }: { subscriptionId: string; level: string }) {
  const [confirm, setConfirm] = useState(false);
  const cancel = trpc.payments.methodCancel.useMutation();
  const utils = trpc.useUtils();
  const confirmed = cancel.data?.state === 'confirmed';
  async function stop() {
    try {
      await cancel.mutateAsync({ subscriptionId });
      await utils.payments.methodMembership.invalidate();
    } catch {
      // The mutation exposes its error below. An uncertain response never means cancellation succeeded.
    }
  }
  return (
    <div className="grid gap-2 text-sm" data-testid="waffo-cancel">
      {!confirm && <Button variant="outline" type="button" onClick={() => setConfirm(true)}>
        取消 {level} 自动续费
      </Button>}
      {confirm && !confirmed && <>
        <p>取消后不再扣下期费用，已付会员可用到本期结束。创始会员到期后将失去续费优惠。</p>
        <div className="flex gap-2">
          <Button type="button" disabled={cancel.isPending} onClick={() => void stop()}>
            {cancel.isPending ? '正在核对…' : '确认停止续费'}
          </Button>
          <Button type="button" variant="outline" disabled={cancel.isPending} onClick={() => setConfirm(false)}>返回</Button>
        </div>
      </>}
      {confirmed && <p role="status">已停止续费，会员可用到本期结束。</p>}
      {(cancel.isError || cancel.data?.state === 'pending') &&
        <p role="alert">停止续费的结果还未确认，请稍后重新核对或联系客服。</p>}
    </div>
  );
}
