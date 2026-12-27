/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { GrowthSummary } from '@repo/api/src/shared/growth';

export function needsReconfirmation(facts: Pick<GrowthSummary, 'bindings'>,
  goal: Pick<GrowthSummary['goals'][number], 'platform' | 'bindingId' | 'positioningVersionId'>, version: string) {
  return goal.positioningVersionId !== version ||
    (!!facts.bindings && (!goal.bindingId || goal.bindingId !== facts.bindings[goal.platform]));
}
