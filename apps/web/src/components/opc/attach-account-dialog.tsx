'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useState } from 'react';
import light from '@/components/design/light-tokens.module.css';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ADD_PLATFORMS } from '@/components/publish-monitor/AddAccountForm';
import { platformName } from '@/components/publish-monitor/labels';
import { platformComingSoon } from '@repo/api/src/shared/platformAvailability';
import { trpc } from '@/trpc/client';

const panelStyle = {
  background: 'var(--gl-surface)', borderColor: 'var(--gl-border)', color: 'var(--gl-text)',
  borderRadius: 'var(--gl-radius-dialog)', boxShadow: 'var(--gl-shadow-dialog)',
};
const ghostStyle = { background: 'transparent', borderColor: 'var(--gl-border-control)', color: 'var(--gl-text-body)' };

const REFUSALS: Record<string, string> = {
  PUBLISH_MONITOR_PLATFORM_HAS_ACCOUNT: '这份定位在这个平台已经有账号了，换一个平台。',
  OPC_DRAFT_NOT_ATTACHABLE: '这份定位还没定稿或已删除，不能归到账号。',
  OPC_DRAFT_NOT_CURRENT: '这份定位已经有更新的版本了，请在新版本上归到账号。',
};

/**
 * TOPIC-MULTI (Owner 2026-12-21, g-graylum#1341): 归到账号 for a finalized positioning under 待归类. The user picks the platform;
 * the account is made for it and shows "我的 <平台> 账号", renamed later in the rail (the same rule as 定稿, auto-account.ts).
 */
export function AttachAccountDialog({ draftId, name, onDone, onCancel }: {
  draftId: string; name: string; onDone: () => void; onCancel: () => void;
}) {
  const platforms = ADD_PLATFORMS.filter(platform => !platformComingSoon(platform));
  const [platform, setPlatform] = useState<(typeof platforms)[number]>(platforms.includes('youtube') ? 'youtube' : platforms[0]);
  const [error, setError] = useState('');
  const attach = trpc.opc.attachDraftAccount.useMutation(), nameAccount = trpc.opc.accountUiChange.useMutation();
  const busy = attach.isPending || nameAccount.isPending;
  async function confirm() {
    setError('');
    try {
      const added = await attach.mutateAsync({ draftId, platform });
      // A new account shows its readable name; a replayed one already has whatever the user gave it.
      if (added.created) await nameAccount.mutateAsync({ accountProjectId: added.accountProjectId, requestId: crypto.randomUUID(),
        expectedRevision: 1, name: `我的 ${platformName(platform)} 账号` }).catch(() => undefined);
      onDone();
    } catch (cause) {
      const code = cause instanceof Error ? cause.message : '';
      setError(REFUSALS[code] ?? '没有归到账号，请稍后再试。');
    }
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) onCancel(); }}>
    <DialogContent className={`${light.light} sm:max-w-md`} style={panelStyle}>
      <DialogHeader>
        <DialogTitle style={{ color: 'var(--text-primary)' }}>归到账号</DialogTitle>
        <DialogDescription style={{ color: 'var(--text-secondary)' }}>
          把「<span className="break-all">{name}</span>」放到一个账号下。会新建账号「我的 {platformName(platform)} 账号」，之后可以在左侧改名。
        </DialogDescription>
      </DialogHeader>
      <label className="grid gap-1 text-sm">平台
        <select className="h-11 rounded-lg border px-3" value={platform} disabled={busy}
          onChange={event => setPlatform(event.target.value as typeof platform)}>
          {platforms.map(code => <option key={code} value={code}>{platformName(code)}</option>)}
        </select>
      </label>
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      <DialogFooter className="gap-2">
        <Button variant="outline" style={ghostStyle} disabled={busy} onClick={onCancel}>取消</Button>
        <Button disabled={busy} onClick={() => void confirm()}>{busy ? '正在归到账号…' : '确定'}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
