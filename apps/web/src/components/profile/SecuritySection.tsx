/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { MockUser } from './PersonalInfoCard';
import { SecuritySettingsCard } from '@/components/profile/SecuritySettingsCard';
import { AccountErasureCard } from '@/components/profile/AccountErasureCard';
import { DataUseConsentCard } from '@/components/profile/DataUseConsentCard';
import { DATA_USE_CONSENT_VISIBLE } from '@/components/profile/dataUseConsentVisibility';

export default function SecuritySection({ user }: { user: MockUser }) {
  return <>
    <SecuritySettingsCard user={user} />
    {DATA_USE_CONSENT_VISIBLE && <DataUseConsentCard />}
    <AccountErasureCard user={user} />
  </>;
}
