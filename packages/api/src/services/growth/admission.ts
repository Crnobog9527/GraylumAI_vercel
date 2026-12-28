/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { z } from 'zod';
import type { goalsAcceptInput } from '../../shared/growth/contract';
import { readPositioningProfileEntitlement } from '../membershipEntitlements';
import { listBusinesses } from '../opc/businessArchive';
import { positionPreview, GrowthRefused } from './store';

/** A fresh read on every write: the tier the page was opened with is never trusted. */
export async function requireGrowthMember(admin: SupabaseClient, actorId: string): Promise<void> {
  const { level } = await readPositioningProfileEntitlement(admin, actorId);
  if (level === 'free') throw new GrowthRefused('GROWTH_MEMBERSHIP_REQUIRED');
}

/**
 * Goals are made from the brand's current finalized positioning: none, an older one, or one that may no longer be used (its report was taken
 * back) is refused, and the page has to read again. The database checks once more that the version belongs to this user and this brand.
 */
export async function requireCurrentPositioning(admin: SupabaseClient, actorId: string, input: z.output<typeof goalsAcceptInput>): Promise<void> {
  const [businesses, usable] = await Promise.all([listBusinesses(admin, actorId), admin.rpc('opc_workspace_sources', { p_actor_id: actorId })]);
  if (usable.error || !Array.isArray(usable.data)) throw new GrowthRefused('GROWTH_UNAVAILABLE');
  const business = businesses.find(row => row.businessId === input.businessId);
  if (!business) throw new GrowthRefused('GROWTH_NOT_FOUND');
  if (input.goals.some(goal => goal.bindingId)) {
    const view = await positionPreview(admin, actorId, { businessId: input.businessId, change: { action: 'read' } });
    if (!view.enabled || input.goals.some(goal => !goal.bindingId || !view.accounts.some(ac =>
      ac.active && ac.platform === goal.platform && ac.bindingId === goal.bindingId && ac.basisId === goal.positioningVersionId))) {
      throw new GrowthRefused('GROWTH_POSITIONING_REQUIRED');
    }
  }
  const current = business.currentSourceVersionId;
  if (!current || !usable.data.includes(current) || input.goals.some(goal => goal.positioningVersionId !== current)) {
    throw new GrowthRefused('GROWTH_POSITIONING_REQUIRED');
  }
}
