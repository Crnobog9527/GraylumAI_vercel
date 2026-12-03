/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { AdminConfirmDialog, type AdminConfirmChange } from '@/components/admin/AdminConfirmDialog';
import { toast } from '@/components/ui/sonner';
import { getSafeErrorMessage } from '@/lib/safe-error-message';
import { trpc } from '@/trpc/client';
import {
  bindableSkills, canRebind, modulesUsingSkill, moduleSkillSummary, skillDisplayName, type ModuleBinding, type ModuleSkill,
} from './moduleSkillView';
import type { FeatureModule } from './promptsShared';

type Pending =
  | { kind: 'archive'; skill: ModuleSkill }
  | { kind: 'bind'; to: ModuleSkill | null };

const muted = { color: 'var(--text-tertiary)' };
const strong = { color: 'var(--text-primary)' };
const box = { background: 'var(--bg-tertiary)' };

/**
 * The Skill behind one module: which one and which version it runs, taking the Skill out of service, and switching or
 * removing the binding. These were the working parts of the retired text-Skill page; every change is confirmed first and
 * reports whether it was saved.
 */
export function ModuleSkillDialog({ module, bindings, bindingsComplete, skills, onClose, onChanged }: {
  module: FeatureModule | null;
  /** Every module's binding, whatever category and page the table shows: an archive stops all of them. */
  bindings: readonly ModuleBinding[];
  /** False when the bindings could not be read in full: an archive is then not offered, since its reach is unknown. */
  bindingsComplete: boolean;
  skills: readonly ModuleSkill[];
  onClose: () => void;
  onChanged: () => Promise<unknown>;
}) {
  const [pending, setPending] = useState<Pending | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [target, setTarget] = useState('');
  const done = (message: string) => async () => { await onChanged(); toast.success(message); setPending(null); };
  const failed = (error: unknown) => setFailure(getSafeErrorMessage(error, '没有保存成功，请稍后再试'));
  const archive = trpc.skills.archive.useMutation({ onError: failed });
  const bind = trpc.skills.bindModule.useMutation({ onError: failed });
  if (!module) return null;

  const byId = new Map(skills.map(skill => [skill.id, skill]));
  const skill = module.skill_id ? byId.get(module.skill_id) ?? null : null;
  const summary = moduleSkillSummary(module, byId);
  const sharing = skill ? modulesUsingSkill(skill.id, bindings) : [];
  const options = bindableSkills(module, skills);
  const rebindable = canRebind(module);
  const ask = (next: Pending) => { setFailure(null); setPending(next); };

  const confirm = () => {
    if (!pending) return;
    setFailure(null);
    if (pending.kind === 'archive') {
      archive.mutate({ id: pending.skill.id }, { onSuccess: done(`已保存并生效：${skillDisplayName(pending.skill, bindings)}已归档`) });
    } else {
      bind.mutate({ id: module.id, skillId: pending.to?.id ?? null }, { onSuccess: done(pending.to
        ? `已保存：模块「${module.title}」改为使用${skillDisplayName(pending.to, bindings)}` : `已保存：模块「${module.title}」已解除绑定`) });
    }
  };

  const text = (): { title: string; changes: AdminConfirmChange[]; warning: string; confirmLabel: string } | null => {
    if (!pending) return null;
    if (pending.kind === 'archive') {
      const titles = modulesUsingSkill(pending.skill.id, bindings).map(item => `「${item.title}」`).join('、');
      return {
        title: '归档这个 Skill？',
        changes: [{ label: 'Skill 状态', from: '已发布', to: '已归档' }],
        warning: `保存后立即生效：用这个 Skill 的模块${titles ? `（${titles}）` : ''}不能再发起新的对话请求。要恢复，打开模块重新发布一次 Skill。`,
        confirmLabel: '确认归档',
      };
    }
    return {
      title: pending.to ? '更换绑定的 Skill？' : '解除绑定？',
      changes: [{ label: '绑定的 Skill', from: skill ? `${skillDisplayName(skill, bindings)}（第 ${skill.published_version} 版）` : '没有读到',
        to: pending.to ? `${skillDisplayName(pending.to, bindings)}（第 ${pending.to.published_version} 版）` : '不绑定' }],
      warning: pending.to
        ? '更换后，这个模块重新上架时按新的 Skill 运行。模块的名称、说明和模型不变。'
        : '解除后这个模块没有 Skill，不能上架，直到重新绑定或重新发布一个 Skill。',
      confirmLabel: pending.to ? '确认更换' : '确认解除',
    };
  };
  const confirmText = text();

  return (
    <>
      <Dialog open onOpenChange={(open) => { if (!open && !pending) onClose(); }}>
        <DialogContent data-testid="admin-module-skill-dialog" className="max-w-lg"
          style={{ background: 'var(--bg-secondary)', border: '1px solid var(--border-primary)' }}>
          <DialogHeader>
            <DialogTitle style={strong}>模块「{module.title}」的 Skill</DialogTitle>
            <DialogDescription style={muted}>查看它在用哪个 Skill、哪一版，停用这个 Skill，或更换、解除绑定。</DialogDescription>
          </DialogHeader>

          <div className="space-y-4 text-sm">
            <div className="space-y-1 rounded-lg p-3" style={box}>
              <p className="flex flex-wrap items-center gap-2" style={strong}>
                <span className="break-all font-medium">{summary.label}</span>
                {skill && <Badge className={summary.runnable ? 'bg-emerald-500/20 text-emerald-400' : 'bg-rose-500/20 text-rose-400'}>
                  {summary.detail}</Badge>}
              </p>
              {!skill && <p style={muted}>{module.skill_id ? summary.detail
                : '这个模块现在没有 Skill，用户用不了它。可以在下面绑定一个已发布的 Skill，或关掉这里点这一行的编辑来发布一个新的。'}</p>}
              {skill && <p className="break-all font-mono text-xs" style={muted}>
                内部编号 {skill.skill_key}{skill.published_content_hash ? ` · 内容指纹 ${skill.published_content_hash.slice(0, 16)}…` : ''}</p>}
              {sharing.length > 1 && <p className="text-xs" style={muted}>共 {sharing.length} 个模块在用这个 Skill：{sharing.map(item => item.title).join('、')}</p>}
              <p className="text-xs" style={muted}>改 Skill 的文件和步骤、发布新版本：关掉这里，点这一行的编辑。</p>
            </div>

            <div className="space-y-2">
              <p className="font-medium" style={strong}>停用这个 Skill</p>
              <p className="text-xs" style={muted}>归档是紧急停用：用它的所有模块都不能再发起新请求。只想让一个模块不展示，用列表里的“下架”。</p>
              {!bindingsComplete && <p role="alert" className="text-xs text-amber-400">
                没能读全"哪些模块在用哪个 Skill"，现在不能确定归档会影响哪些模块，所以暂时不能归档。请关掉面板点刷新后再试。</p>}
              <Button data-testid="admin-module-skill-archive" variant="outline"
                disabled={!skill || skill.status !== 'published' || !bindingsComplete}
                onClick={() => skill && ask({ kind: 'archive', skill })}
                className="border-rose-500/40 text-rose-400 hover:bg-rose-500/10">
                {skill?.status === 'archived' ? '已归档' : '归档 Skill'}
              </Button>
            </div>

            <div className="space-y-2">
              <p className="font-medium" style={strong}>更换或解除绑定</p>
              {!rebindable ? (
                <p className="text-xs text-amber-400">这个模块正在展示中。先在列表里把它下架，才能更换或解除绑定。</p>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <Select value={target} onValueChange={setTarget}>
                    <SelectTrigger data-testid="admin-module-skill-target" className="h-9 w-56"
                      style={{ background: 'var(--bg-tertiary)', borderColor: 'var(--border-primary)' }}>
                      <SelectValue placeholder={options.length ? '选择另一个已发布的 Skill' : '没有其他已发布的 Skill'} />
                    </SelectTrigger>
                    <SelectContent style={{ background: 'var(--bg-secondary)', borderColor: 'var(--border-primary)' }}>
                      {options.map(option => (
                        <SelectItem key={option.id} value={option.id}>{skillDisplayName(option, bindings)} · 第 {option.published_version} 版</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button variant="outline" disabled={!byId.get(target)} onClick={() => ask({ kind: 'bind', to: byId.get(target) ?? null })}
                    className="border-[var(--border-primary)]">更换绑定</Button>
                  <Button variant="outline" disabled={!module.skill_id} onClick={() => ask({ kind: 'bind', to: null })}
                    className="border-[var(--border-primary)]">解除绑定</Button>
                </div>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {confirmText && (
        <AdminConfirmDialog
          open
          title={confirmText.title}
          subject={`模块「${module.title}」`}
          changes={confirmText.changes}
          warning={confirmText.warning}
          confirmLabel={confirmText.confirmLabel}
          danger={pending?.kind === 'archive' || (pending?.kind === 'bind' && pending.to === null)}
          reason="none"
          pending={archive.isPending || bind.isPending}
          error={failure}
          onConfirm={confirm}
          onCancel={() => { setPending(null); setFailure(null); }}
        />
      )}
    </>
  );
}
