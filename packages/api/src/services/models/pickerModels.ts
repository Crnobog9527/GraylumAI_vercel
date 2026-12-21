/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { queryCatalogRead } from '../turn/settings/catalogCache';
import { RUNTIME_MODEL_COLUMNS } from './runtimeEligibility';

// Both pickers read the same window's model rows. Preserve the original database order.
export function pickerModels(db: SupabaseClient, ids: string[]) {
  return queryCatalogRead(db, 'models', 'picker-models:' + JSON.stringify(ids),
    () => db.from('ai_models').select(RUNTIME_MODEL_COLUMNS).in('id', ids));
}
