/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it, vi } from 'vitest';
import { attachAccountKey, attachDraftAccount } from './draftAttach';

const PROFILE = '77777777-2222-4333-8444-555555555555';
const DRAFT = '11111111-2222-4333-8444-555555555555', BUSINESS = '99999999-2222-4333-8444-555555555555';
const added = { accountProjectId: 'aaaaaaaa-2222-4333-8444-555555555555', businessId: BUSINESS, platform: 'youtube',
  account: 'youtube-11111111', created: true };
const VERSION = 'bbbbbbbb-2222-4333-8444-555555555555';
const list = (draft: object, current: string | null = VERSION) => ({
  list: async () => ({ drafts: [{ draftId: DRAFT, businessId: BUSINESS, state: 'published', ...draft }] }),
  library: async () => ({ businesses: [{ businessId: BUSINESS, sourceVersionId: current }] }),
  read: async () => ({ report: { id: VERSION } }) });

describe('归到账号 (TOPIC-MULTI, Owner 2026-12-21)', () => {
  it('adds an account on the chosen platform to the positioning\'s own business, with a key fixed per positioning', async () => {
    const rpc = vi.fn(async () => ({ data: added, error: null }));
    await expect(attachDraftAccount(list({}), { rpc } as never, PROFILE, { draftId: DRAFT, platform: 'youtube' })).resolves.toEqual(added);
    expect(rpc).toHaveBeenCalledWith('publish_monitor_account_add', { a: PROFILE, p_business: BUSINESS, p_platform: 'youtube',
      p_account: 'youtube-11111111' });
    expect(attachAccountKey('youtube', DRAFT)).toBe(attachAccountKey('youtube', DRAFT));
  });
  it('refuses a positioning that is not the user\'s, not finalized, or whose conversation was deleted', async () => {
    const rpc = vi.fn();
    for (const draft of [{ draftId: 'other' }, { state: 'draft' }, { conversationDeleted: true }, { businessId: undefined }])
      await expect(attachDraftAccount(list(draft), { rpc } as never, PROFILE, { draftId: DRAFT, platform: 'youtube' }))
        .rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'OPC_DRAFT_NOT_ATTACHABLE' });
    expect(rpc).not.toHaveBeenCalled();
  });
  it('refuses an older positioning of a business whose current one is another (review of #2208)', async () => {
    const rpc = vi.fn();
    for (const current of ['cccccccc-2222-4333-8444-555555555555', null])
      await expect(attachDraftAccount(list({}, current), { rpc } as never, PROFILE, { draftId: DRAFT, platform: 'youtube' }))
        .rejects.toMatchObject({ code: 'CONFLICT', message: 'OPC_DRAFT_NOT_CURRENT' });
    expect(rpc).not.toHaveBeenCalled();
  });
  it('passes the database\'s refusal on (one account per platform, not yet open platforms)', async () => {
    const rpc = vi.fn(async () => ({ data: null, error: { message: 'PUBLISH_MONITOR_PLATFORM_HAS_ACCOUNT' } }));
    await expect(attachDraftAccount(list({}), { rpc } as never, PROFILE, { draftId: DRAFT, platform: 'youtube' }))
      .rejects.toMatchObject({ code: 'CONFLICT', message: 'PUBLISH_MONITOR_PLATFORM_HAS_ACCOUNT' });
    await expect(attachDraftAccount(list({}), { rpc } as never, PROFILE, { draftId: DRAFT, platform: 'xiaohongshu' }))
      .rejects.toMatchObject({ code: 'CONFLICT', message: 'PUBLISH_MONITOR_PLATFORM_COMING_SOON' });
  });
});
