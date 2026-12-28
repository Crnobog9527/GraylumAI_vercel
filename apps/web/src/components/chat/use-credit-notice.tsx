/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useContext } from 'react';
import Link from 'next/link';
import { FreeChatContext, TOP_UP_HREF } from '@/lib/balance-cut';

// For the fixed minutes and voice messages only. Resolve the account here, before a toast leaves the workspace.
export function useCreditNotice() {
  const free = useContext(FreeChatContext);
  return (message: string) => {
    if (!free || !message.includes('充值')) return message;
    const [before, after] = message.split('充值');
    return <>{before}<Link className="underline" href={TOP_UP_HREF}>订阅会员</Link>{after}</>;
  };
}
