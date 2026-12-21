'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useEffect, useState } from 'react';
import { CreditCard, Loader2, Save } from 'lucide-react';
import { toast } from 'sonner';
import { trpc } from '@/trpc/client';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { getSafeErrorMessage } from '@/lib/safe-error-message';

const cardStyle = { background: 'var(--bg-secondary)', border: '1px solid var(--border-primary)' };
export const OVERDRAFT_LIMIT = 100;

/** The box's text as a whole number of credits from 0 to 100; an empty box is never read as 0. */
export function parseOverdraftDraft(text: string): { ok: true; value: number } | { ok: false; message: string } {
  const trimmed = text.trim();
  if (!/^\d{1,3}$/.test(trimmed) || Number(trimmed) > OVERDRAFT_LIMIT) {
    return { ok: false, message: `请填 0 到 ${OVERDRAFT_LIMIT} 之间的整数` };
  }
  return { ok: true, value: Number(trimmed) };
}

export type OverdraftView = { overdraftCredits: number; source: 'configured' | 'default' | 'invalid'; defaultCredits: number };

/** What is in effect now, in a sentence. */
export function overdraftSummary(view: OverdraftView) {
  const now = `当前每轮最多透支 ${view.overdraftCredits} 积分`;
  if (view.source === 'default') return `${now}（还没保存过，按默认值 ${view.defaultCredits}）。`;
  if (view.source === 'invalid') return `${now}（保存的值无法使用，按默认值 ${view.defaultCredits}；请重新保存）。`;
  return view.overdraftCredits === 0 ? `${now}，余额用完就停，不透支。` : `${now}。`;
}

/**
 * BILL-ACTUAL (Owner 2026-12-09: "你直接把它加在我的管理后台，让我们随时调整"): «每轮最多透支积分（Graylum 承担）». How far a reply
 * may run past the user's balance; the user never owes it. Saved through admin.updateOverdraftCredits; each turn freezes the
 * value it opened with, so a save reaches only turns opened after it.
 */
export function OverdraftCard() {
  const query = trpc.admin.getOverdraftCredits.useQuery(undefined, { retry: false, refetchOnWindowFocus: false });
  const save = trpc.admin.updateOverdraftCredits.useMutation({ retry: false });
  const [draft, setDraft] = useState<string | null>(null);
  const saved = query.data?.overdraftCredits;
  useEffect(() => { if (saved !== undefined) setDraft(String(saved)); }, [saved]);

  const onSave = async () => {
    if (draft === null) return;
    const parsed = parseOverdraftDraft(draft);
    if (!parsed.ok) { toast.error(parsed.message); return; }
    try {
      const result = await save.mutateAsync({ overdraftCredits: parsed.value });
      toast.success(result.auditRecorded ? '已保存，之后新开的回合按新额度' : '已保存（操作记录没有写上，请留意）');
      await query.refetch();
    } catch (error) {
      toast.error(getSafeErrorMessage(error, '保存失败，请稍后重试'));
    }
  };

  return (
    <Card className="mb-6" style={cardStyle} data-testid="admin-overdraft">
      <CardHeader>
        <CardTitle className="flex items-center gap-2" style={{ color: 'var(--text-primary)' }}>
          <CreditCard className="h-5 w-5" /> 每轮最多透支积分（Graylum 承担）
        </CardTitle>
        <CardDescription style={{ color: 'var(--text-tertiary)' }}>
          回答生成到一半余额用完时，最多再多生成这么多积分的内容，由 Graylum 承担，不向用户追收。
        </CardDescription>
      </CardHeader>
      <CardContent>
        {query.isLoading && <Loader2 className="h-4 w-4 animate-spin" />}
        {query.error && <p className="text-sm" style={{ color: 'var(--warning)' }}>读取失败，请刷新页面重试。</p>}
        {query.data && draft !== null && (
          <div className="space-y-4">
            <p className="text-sm" style={{ color: 'var(--text-secondary)' }} data-testid="admin-overdraft-current">
              {overdraftSummary(query.data)}
            </p>
            <div className="space-y-2 sm:max-w-xs">
              <Label htmlFor="admin-overdraft-credits" style={{ color: 'var(--text-primary)' }}>每轮最多透支积分</Label>
              <Input id="admin-overdraft-credits" inputMode="numeric" value={draft} onChange={event => setDraft(event.target.value)} />
              <p className="text-xs" style={{ color: 'var(--text-tertiary)' }}>
                0 到 {OVERDRAFT_LIMIT} 的整数。改了只影响之后新开的回合；0 表示不透支。
              </p>
            </div>
            <Button onClick={onSave} disabled={save.isPending}>
              {save.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} 保存透支额度
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
