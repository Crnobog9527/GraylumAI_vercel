/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { notFound } from 'next/navigation';
import { stagingRuntimeWindow } from '@repo/api/src/services/turn/settings/stagingEnvironment';
import { WorkspaceFrame } from '@/components/opc/workspace-frame';
import { Studio } from './studio';

export const dynamic = 'force-dynamic';

export default function Page() {
  try { stagingRuntimeWindow(process.env, true); } catch { notFound(); }
  return <WorkspaceFrame area="library"><Studio /></WorkspaceFrame>;
}
