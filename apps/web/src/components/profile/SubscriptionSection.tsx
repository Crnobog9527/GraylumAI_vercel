/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { MockUser } from './PersonalInfoCard';
import { PaymentNoticeInbox } from '@/components/profile/PaymentNoticeInbox';
import { PaymentDisputeNotice } from '@/components/profile/PaymentDisputeNotice';
import { SubscriptionCard, CreditStatsCard } from '@/components/profile/SubscriptionCard';
import BillingRecordsCard from '@/components/profile/BillingRecordsCard';

export default function SubscriptionSection({ user }: { user: MockUser }) {
  return <>
    <PaymentDisputeNotice />
    <PaymentNoticeInbox />
    <SubscriptionCard user={user} />
    <BillingRecordsCard />
    <CreditStatsCard user={user} />
  </>;
}
