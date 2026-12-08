/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { NextResponse } from 'next/server';
import { tickAdmission } from '@repo/api/src/services/modelAdmission/runner';
import { createCronServiceClient, validateCronRequest } from '@/lib/cron-auth';

export const runtime = 'nodejs';
// MODEL-ADMIT: one step of the active admission measurement. The runner starts a paid sample only with enough of this limit
// left, never sends one twice, and leaves the rest to the next minute's step (its lease keeps two steps from overlapping).
export const maxDuration = 300;

export async function GET(request: Request) {
  const unauthorized = validateCronRequest(request, 'model-admission');
  if (unauthorized) return unauthorized;
  const db = createCronServiceClient();
  if (!db) return NextResponse.json({ error: 'Server configuration error' }, { status: 500 });
  try {
    return NextResponse.json({ success: true, outcome: await tickAdmission(db) });
  } catch {
    return NextResponse.json({ error: 'Model admission step failed' }, { status: 500 });
  }
}
