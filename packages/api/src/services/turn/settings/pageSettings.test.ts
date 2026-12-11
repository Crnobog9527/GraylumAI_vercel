/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { withCatalogRequest, pageSettingsRows } from './catalogCache';
import { pageSettingsForRequest } from './pageSettings';
import { readModelChoiceSettings } from './defaultModel';
import { readFusionSettings } from '../../fusion/settings';
import { readPublicFeatures } from '../../publishMonitor/publicFeatures';
import { assertPublishMonitorEnabled } from '../../publishMonitor/foundation';
import { libraryRecognition } from '../../library/recognition';

function database() {
  const settings = new Map<string, unknown>([['maintenance_mode', false], ['publish_monitor_enabled', true]]);
  const read = vi.fn(async (_column: string, keys: string[]) => ({
    data: keys.filter(key => settings.has(key)).map(key => ({ key, value: settings.get(key) })), error: null,
  }));
  const from = vi.fn(() => ({ select: () => ({ in: read }) }));
  return { client: { from } as unknown as SupabaseClient, read, settings };
}

describe('logged-in page settings', () => {
  it('uses one read across maintenance, independent procedures and concurrent checks, fresh next request', async () => {
    const db = database();
    const paths = ['publishMonitor.connections', 'publishMonitor.data', 'publishMonitor.features', 'fusionReview.available'];
    async function request(enabled: boolean) {
      await withCatalogRequest(async () => {
        const rows = pageSettingsForRequest(db.client, paths);
        const [result, features, fusion] = await Promise.all([
          rows, readPublicFeatures(db.client), readFusionSettings(db.client),
          enabled ? assertPublishMonitorEnabled(db.client) : expect(assertPublishMonitorEnabled(db.client)).rejects.toThrow('PUBLISH_MONITOR_DISABLED'),
        ]);
        expect(features).toEqual({ ownData: enabled, weeklyReview: false, publish: false });
        expect(fusion.compare.enabled).toBe(false);
        expect(result?.data?.find(row => row.key === 'maintenance_mode')?.value).toBe(!enabled);
        expect(pageSettingsRows(database().client, ['maintenance_mode'])).toBeUndefined();
        expect(pageSettingsRows(db.client, ['unrelated_private_setting'])).toBeUndefined();
      }, true);
    }
    await request(true);
    db.settings.set('publish_monitor_enabled', false);
    db.settings.set('maintenance_mode', true);
    await request(false);
    expect(db.read).toHaveBeenCalledTimes(2);
    expect(db.read.mock.calls[0]![1].sort()).toEqual([
      'fusion_compare_max_models', 'fusion_settings', 'maintenance_mode', 'publish_monitor_enabled',
      'publish_monitor_publish_listed', 'publish_monitor_review_enabled',
    ]);
  });

  it('shares one read with both model pickers and preserves missing rows', async () => {
    const db = database();
    await withCatalogRequest(async () => {
      const paths = ['runtime.choices', 'opc.catalog', 'fusionCompare.options'];
      const rows = pageSettingsForRequest(db.client, paths);
      const [one, two] = await Promise.all([readModelChoiceSettings(db.client), readModelChoiceSettings(db.client)]);
      expect(one).toEqual(two);
      expect(one.data).toEqual([]);
      expect((await rows)?.data?.map(row => row.key)).toEqual(['maintenance_mode']);
      expect(db.read).toHaveBeenCalledTimes(1);
    }, true);
  });

  // DB-PERF step 2: the library page's scan switch used to be a second settings read in the same batch.
  it('answers the library scan switch from the batch read, and reads it alone elsewhere', async () => {
    const db = database();
    const single = vi.fn(async () => ({ data: { value: true }, error: null }));
    const from = db.client.from as unknown as ReturnType<typeof vi.fn>;
    from.mockImplementation(() => ({ select: () => ({ in: db.read, eq: () => ({ maybeSingle: single }) }) }));
    const recognition = libraryRecognition(db.client, '00000000-0000-4000-8000-000000000001');
    for (const value of [true, false, 'true']) {
      db.settings.set('library_scan_recognition_enabled', value);
      await withCatalogRequest(async () => {
        const rows = pageSettingsForRequest(db.client, ['library.recognitionEnabled', 'opc.library']);
        expect(await recognition.recognitionEnabled()).toBe(value === true);
        expect((await rows)?.data?.map(row => row.key).sort()).toEqual(['library_scan_recognition_enabled', 'maintenance_mode']);
      }, true);
    }
    expect(db.read).toHaveBeenCalledTimes(3);
    db.settings.delete('library_scan_recognition_enabled');
    await withCatalogRequest(async () => {
      pageSettingsForRequest(db.client, ['library.recognitionEnabled']);
      expect(await recognition.recognitionEnabled()).toBe(false);
    }, true);
    db.read.mockResolvedValueOnce({ data: null, error: { code: 'XX000' } } as never);
    await withCatalogRequest(async () => {
      pageSettingsForRequest(db.client, ['library.recognitionEnabled']);
      expect(await recognition.recognitionEnabled()).toBe(false);
    }, true);
    expect(single).not.toHaveBeenCalled();
    expect(await recognition.recognitionEnabled()).toBe(true);
    expect(single).toHaveBeenCalledTimes(1);
  });

  it('does not prefetch without service role or in mutation and background contexts', async () => {
    const db = database();
    expect(pageSettingsForRequest(db.client, [])).toBeUndefined();
    await withCatalogRequest(async () => expect(pageSettingsForRequest(db.client, [])).toBeUndefined());
    await withCatalogRequest(async () => expect(pageSettingsForRequest(null, [])).toBeUndefined(), true);
    expect(db.read).not.toHaveBeenCalled();
  });
});
