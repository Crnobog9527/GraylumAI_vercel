/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { stagingRuntimeWindow } from '@repo/api/src/services/turn/settings/stagingEnvironment';
import { WorkspaceFrame } from '@/components/opc/workspace-frame';
import { Studio } from '@/app/(zh-hans)/app/avatar-video/studio';

export const dynamic = 'force-dynamic';

export default async function Page() {
  try { stagingRuntimeWindow(process.env, true); } catch { notFound(); }
  if ((await headers()).get('host') !== 'auth-staging.graylum.com') notFound();
  return <WorkspaceFrame area="avatar-video"><Studio allowRehearsal /></WorkspaceFrame>;
}
