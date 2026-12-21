/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useState } from 'react';
import { trpc } from '@/trpc/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

export function AvatarDailyLimit({ saved, onSaved }: { saved: unknown; onSaved: () => Promise<boolean> }) {
  const [draft, setDraft] = useState('');
  const [unread, setUnread] = useState(false);
  const update = trpc.settings.updateSystemSettings.useMutation({
    onSuccess: async () => {
      setUnread(!(await onSaved()));
      setDraft('');
    },
  });
  const value = Number(draft);
  const valid = /^\d+$/.test(draft) && Number.isSafeInteger(value);
  const locked = update.isPending || unread;
  const current = typeof saved === 'number' && Number.isSafeInteger(saved) && saved >= 0 ? saved + ' 次' : '未设置';
  return <Card>
    <CardHeader>
      <CardTitle>数字分身</CardTitle>
      <CardDescription>真实生成尚未开放。这里只保存上限，模拟体验不计次数。设为 0 表示不允许生成。</CardDescription>
    </CardHeader>
    <CardContent className="space-y-3">
      <label htmlFor="avatar-limit">每人每天最多生成的视频数（当前{current}）</label>
      <div className="flex flex-wrap gap-2">
        <Input id="avatar-limit" inputMode="numeric" className="w-36" value={draft} disabled={locked}
          placeholder="输入次数" onChange={e => { setDraft(e.target.value); update.reset(); }} />
        <Button type="button" disabled={locked || !valid || saved === value}
          onClick={() => update.mutate({ key: 'avatar_video_daily_limit', value })}>
          {update.isPending ? '保存中…' : '保存上限'}
        </Button>
      </div>
      <div aria-live="polite">
        {unread ? <p role="alert">已提交，重新读取失败，请刷新后核对。</p>
          : update.error ? <p role="alert">保存失败，请稍后重试。</p>
          : draft && !valid ? <p role="alert">请填写 0 或正整数。</p>
          : update.isSuccess ? <p>已保存，请核对当前上限。</p> : null}
      </div>
    </CardContent>
  </Card>;
}
