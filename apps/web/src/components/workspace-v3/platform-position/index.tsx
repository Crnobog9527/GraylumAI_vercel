/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronRight, Plus, SlidersHorizontal } from 'lucide-react';
import type { PositionChange, PositionCommand, PositionView } from '@repo/api/src/shared/growth';
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { trpc } from '@/trpc/client';
import { firstOpenWeek } from '@repo/api/src/shared/growth';
import { hasCandidate, migrate, obsolete, outcome, receiptQuery, recover, remember as rememberGoal } from '../goal-canvas/pending';
import { Add, limit, modes, platform, Profile, ReportText, Strategy } from './editor';
import s from './position.module.css';

const reasons: Record<string, string> = {
  multiple: '同平台有多个账号，请先核对归属', draft: '有未完成的修订，请先处理草稿',
  unresolved: '来源有冲突，请先核对', unknown: '底稿来源待核对', unavailable: '原稿已不可用',
  unbound: '请确认定位', reconfirm: '品牌已换版，请核对当前定位', conflict: '定位有变化，请重新核对',
};
const key = (businessId: string) => 'growth:position:' + businessId;
function pendingId(businessId: string) {
  try { return sessionStorage.getItem(key(businessId)) ?? ''; } catch { return ''; }
}

type Props = { businessId: string; report?: Extract<PositionChange, { action: 'publish' | 'review' | 'workflow' }>; onSaved?: () => void; disabled?: boolean };
export function PlatformPosition({ businessId, report, disabled, onSaved }: Props) {
  const [open, toggle] = useState(false);
  return <Dialog open={open} onOpenChange={toggle}>
    <DialogTrigger disabled={disabled} className={report ? s.publish : s.open}><SlidersHorizontal size={15}/>
      {report ? '核对换版影响并定稿' : '平台分工与定位'}</DialogTrigger>
    {open && <DialogContent tone="light" className="max-w-3xl">
      <DialogTitle>平台分工与定位</DialogTitle>
      <DialogDescription>先看影响再采用。已有作品和排期都保留。</DialogDescription>
      <Panel key={businessId} businessId={businessId} report={report} onSaved={onSaved} />
    </DialogContent>}
  </Dialog>;
}

type Restore = { sourceId: string; draftId: string; cancel: () => void };
export function RestorePanel({ businessId, restore, onSaved }: { businessId: string; restore: Restore; onSaved: () => void }) {
  return <Panel businessId={businessId} restore={restore} onSaved={onSaved}/>;
}

function Panel({ businessId, report, onSaved, restore }: Props & { restore?: Restore }) {
  const utils = trpc.useUtils();
  const save = trpc.growth.positionConfirm.useMutation({ retry: false });
  const publish = trpc.growth.positionPublish.useMutation({ retry: false });
  const [view, show] = useState<PositionView>();
  const [notice, notify] = useState('');
  const [include, select] = useState<string[]>([]);
  const [editing, edit] = useState('list');
  const [working, wait] = useState(false);
  const [pending, remember] = useState(() => pendingId(businessId));
  const [proposal, review] = useState<{ command: PositionCommand; result: PositionView }>();
  const body = useRef<HTMLDivElement>(null);
  // A long editor and its confirmation share the same scroller. Never skip the first change.
  useLayoutEffect(() => {
    body.current?.scrollTo({ top: 0 });
  }, [editing, proposal, pending, notice]);
  const active = useRef(false);
  const busy = useRef(false);
  const client = utils.client.growth;
  const reportKey = JSON.stringify(report);
  useEffect(() => {
    let live = true;
    active.current = true;
    const change: PositionChange = reportKey ? JSON.parse(reportKey) : { action: 'read' };
    client.positionPreview.query({ businessId, change }).then(data => {
      if (live && data.businessId === businessId) show(data);
    }).catch(() => { if (live) notify('暂时无法读取定位，请关闭后重试。'); });
    return () => { live = false; active.current = false; };
  }, [businessId, client, reportKey]);
  const run = async (fn: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    wait(true);
    notify('');
    try { await fn(); }
    catch (e) {
      if (!active.current) return;
      const refused = e instanceof Error && /^GROWTH_(OFF|MEMBERSHIP_REQUIRED|NOT_FOUND|VERSION_CONFLICT|POSITIONING_REQUIRED|INPUT_INVALID)$/.test(e.message);
      if (refused) {
        clearPending();
        review(undefined);
        notify(restore ? '版本、权限或账号有变化，请返回报告并核对平台定位。'
          : '版本、字段或权限有变化。请重新读取后核对，未自动覆盖。');
      } else notify('暂时无法核对，请稍后重试。');
    } finally {
      busy.current = false;
      if (active.current) wait(false);
    }
  };
  function clearPending() {
    try { sessionStorage.removeItem(key(businessId)); } catch { /* Keep the mounted state. */ }
    remember('');
  }
  async function refresh(message: string) {
    if (report || restore) {
      review(undefined);
      notify(message);
      if (report?.action === 'publish') void utils.runtime.reportDocument.invalidate({ executionId: report.executionId });
      void utils.opc.read.invalidate();
      void utils.opc.businesses.invalidate();
      void utils.growth.summary.invalidate({ businessId });
      onSaved?.();
      return;
    }
    const next = await client.positionPreview.query({ businessId, change: { action: 'read' } });
    if (!active.current || next.businessId !== businessId) return;
    show(next);
    review(undefined);
    edit('list');
    notify(message);
    void utils.growth.summary.invalidate({ businessId });
    void utils.opc.businesses.invalidate();
    void utils.opc.read.invalidate();
  }
  async function pendingGoal() {
    if (!hasCandidate(businessId)) return false;
    const [facts, owner] = await Promise.all([client.summary.query({ businessId }), utils.client.user.getUserProfile.query()]);
    if (!active.current || facts.businessId !== businessId || !owner.id) throw Error('GROWTH_UNAVAILABLE');
    if (!facts.stage || firstOpenWeek(facts.stage.startsOn, facts.today) > 4) return false;
    const scope = { actor: owner.id, businessId, stage: facts.stage };
    migrate(scope);
    const stage = facts.stage;
    const unresolved = () => recover(scope).filter(r => r.stage.expectedRevision >= stage.revision);
    for (const request of unresolved()) {
      const input = receiptQuery(stage.id, request, facts.bindings);
      if (!input.position || request.stage.expectedRevision !== stage.revision) return true;
      const page = await client.stageReceipts.query(input);
      if (!active.current || page.stage.id !== stage.id || outcome(page, request) !== obsolete) return true;
      rememberGoal(scope, request, true);
    }
    return unresolved().length > 0;
  }
  const preview = (change: PositionChange) => void run(async () => {
    if (await pendingGoal()) return notify('有一笔目标调整待核对，请先回到当前阶段查看结果。');
    if (!active.current) return;
    const result = await client.positionPreview.query({ businessId, change });
    if (!active.current || result.businessId !== businessId || !result.previewHash) return;
    if (!view || result.brandId !== view.brandId || result.revision !== view.revision ||
      JSON.stringify(result.accounts) !== JSON.stringify(view.accounts)) {
      if (report || restore) { select([]); show(result); notify('平台已变化，请再次核对。'); }
      else await refresh('账号或定位已变动，请核对后重新编辑。');
      return;
    }
    review({ command: { businessId, change, previewHash: result.previewHash, requestId: crypto.randomUUID() }, result });
  });
  const confirm = () => void run(async () => {
    if (!proposal || pending || !active.current) return;
    if (await pendingGoal()) return notify('目标调整仍在核对，请先回到当前阶段。');
    if (!active.current) return;
    const { command } = proposal;
    try { sessionStorage.setItem(key(businessId), command.requestId); } catch { /* A retry still uses the same id. */ }
    remember(command.requestId);
    const result = await (report ? publish : save).mutateAsync(command);
    if (!active.current || result.requestId !== command.requestId) return;
    clearPending();
    await refresh(report ? '品牌报告已定稿。' : '已采用。');
  });
  const check = () => void run(async () => {
    const receipt = await client.positionReceipt.query({ businessId, requestId: pending });
    if (!active.current) return;
    clearPending();
    if (receipt && (report || restore) && proposal?.command.requestId !== pending) {
      if (restore) { review(undefined); select([]); }
      notify('已核对，上一笔修改已生效。请重新核对本次定稿。');
      return;
    }
    if (receipt) await refresh('已核对，这次修改已生效。');
    else if (proposal?.command.requestId === pending) notify('尚未查到结果，可按原内容重试。');
    else if (report || restore) notify('暂未查到结果，请核对当前版本。');
    else await refresh('暂未查到结果，请核对当前版本。');
  });
  const [tab, id] = editing.split(':');
  const ac = view?.accounts.find(x => x.id === id);
  const go = (page: string) => { edit(page); notify(''); };
  return <div ref={body} className={s.body} aria-busy={working}>
    {restore && !view && notice && !pending && <button onClick={restore.cancel}>返回报告</button>}
    {notice && <div role="status" className={s.notice}>{notice}
      {!pending && !report && !restore && /未自动覆盖|重试/.test(notice) &&
        <button disabled={working} onClick={() => void run(() => refresh('已读取最新版本。'))}>重新读取</button>}
    </div>}
    {pending ? <div className={s.notice}>正在核对这次修改，暂不提交新的修改。
      <button disabled={working} onClick={check}>核对保存结果</button></div> :
      !view ? !notice && <p>正在读取定位…</p> :
      <fieldset disabled={working}>
        {proposal && <Impact view={proposal.result} command={proposal.command} confirm={confirm} restoring={!!restore} cancel={() => review(undefined)} />}
        {restore ? !proposal && <RestoreOptions view={view} restore={restore} include={include} select={select} preview={preview}/> :
        report ? !proposal && !notice.includes('已定稿') && <button className={s.primary} onClick={() => preview(report)}>查看定稿对各平台的影响</button> :
        <div hidden={!!proposal} className={tab !== 'list' ? s.page : undefined}>
          {tab !== 'list' && <button className={s.back} onClick={() => go('list')}>‹ 返回平台列表</button>}
          {tab === 'list' && <>
            {view.brandUnavailable ? <p className={s.notice}>原品牌定位不可用。请在定位页把新报告定稿，再逐个平台核对。</p> : <>
              <div className={s.line}><h3>品牌共用定位 · 第 {view.history.length} 版</h3>
                {view.enabled && !view.intakeClosed && <div className={s.buttons}>
                  <button onClick={() => go('brand')}>修改定位或恢复旧版</button>
                  <button className={s.primary} onClick={() => go('add')}><Plus size={16}/>添加平台</button>
                </div>}</div>
              <p>{view.fields.map(f => f.value).filter(Boolean).slice(0, 2).join(' · ') || '已有定位定稿'}</p>
            </>}
            {view.accounts.map(x => <div key={x.id} className={s.row}>
              <div><b>{platform(x.platform)} · {x.name}</b>
                <p>{x.mode ? modes[x.mode] : '待核对'} · {x.assignment === 'primary' ? '主平台' : x.assignment === 'secondary' ? '协作平台' : '分工未指定'}</p>
                {x.mode && <p>{x.mode === 'adapt' && 'fields' in x.overrides ?
                  '单独保留 · ' + [...x.overrides.fields.map(f => x.fields.find(k => k.step === f.step && k.field === f.field)?.title || f.field),
                    ...(x.overrides.paragraphs?.length ? ['报告段落'] : [])].join('、') : x.mode === 'independent' ?
                    '保留本账号定稿' : '全部沿用品牌字段'}</p>}
                {x.reason === 'reconfirm' ? <>
                  <strong className={s.tag}>待确认</strong>
                  <span>品牌已换版。{x.mode === 'independent' ? '确认这份独立定位仍适用' : '核对适配内容'}后，才能开新稿。</span>
                </> : <small>{x.reason ? reasons[x.reason] : x.active ? '已确认 · 账号第 ' + x.bindingSeq + ' 版' : '根据已发布的定位判断'}</small>}
              </div>
              {view.enabled && !view.intakeClosed && !view.brandUnavailable && (x.sourceId || x.canReplace) && <div className={s.line}>
                {x.sourceId && <button onClick={() => go('profile:' + x.id)}>分工与简介</button>}
                <button onClick={() => go('bind:' + x.id)}>
                  {x.reason === 'reconfirm' ? '核对并确认' : x.canReplace ? '采用新品牌定位' : '调整定位'}<ChevronRight size={14}/></button>
              </div>}
            </div>)}
            {!view.enabled && !view.intakeClosed && <div className={s.actions}>{view.accounts.some(x => x.pendingDraftId) ?
              <p>请先完成账号修订草稿。若决定放弃，请在定位列表选择「永久删除稿件与成果」。只删除对话仍会保留草稿。</p> :
              <button className={s.primary} onClick={() => preview({ action: 'enable' })}>核对平台定位</button>}</div>}
          </>}
          {tab === 'profile' && ac && <Profile view={view} ac={ac} preview={preview}/>}
          {tab === 'add' && <Add view={view} preview={preview}/>}
          {(tab === 'bind' || tab === 'brand') && <Strategy key={editing} check={account => go('bind:' + account)} view={view} ac={ac} preview={preview}/>}
        </div>}
      </fieldset>}
  </div>;
}

function RestoreOptions({ view, restore, include, select, preview }: {
  view: PositionView; restore: Restore; include: string[]; select: (ids: string[]) => void; preview: (change: PositionChange) => void;
}) {
  const { sourceId, draftId, cancel } = restore;
  const unavailable = !view.enabled ? '请先在「平台分工与定位」核对平台定位。'
    : view.brandUnavailable || !view.history.some(h => h.id === sourceId && h.draftId === draftId) ? '这份报告已不能恢复为品牌定位。'
    : view.brandId === sourceId ? '这份报告已是当前定稿。'
    : view.drafts.some(d => d.id === draftId) ? '请先处理这份报告未完成的修订。' : '';
  return <div className={s.page}>
    {unavailable ? <p role="alert">{unavailable}</p> : <>
      <h3>从原报告恢复品牌定位</h3>
      <p>沿用品牌的账号一起更新。其他账号可在这里一并确认，或稍后单独核对。已有作品和排期保留。</p>
      {view.accounts.filter(a => a.bindingId && a.mode && a.mode !== 'follow' && !a.reason).map(a =>
        <label key={a.id} className={s.check}><input type="checkbox" checked={include.includes(a.id)}
          onChange={e => select(e.target.checked ? [...include, a.id] : include.filter(id => id !== a.id))}/>
          同时确认 {platform(a.platform)} · {a.name} 的{modes[a.mode!]}</label>)}
    </>}
    <div className={s.actions}><button onClick={cancel}>返回报告</button>
      {!unavailable && <button className={s.primary} onClick={() => preview({ action: 'brand', sourceId, include })}>查看恢复影响</button>}
    </div>
  </div>;
}

function removedFields(before: PositionView['fields'], after: PositionView['fields'], prefix = '') {
  return before.filter(f => !after.some(x => x.step === f.step && x.field === f.field)).map(f =>
    <p key={f.step + '.' + f.field}>{prefix}将不再包含「{f.title}」 · {f.value || '留空'}</p>);
}

function Impact({ view, command, confirm, cancel, restoring }: {
  restoring: boolean;
  view: PositionView; command: PositionCommand; confirm: () => void; cancel: () => void;
}) {
  const { action } = command.change;
  const switching = ['brand', 'publish', 'review', 'workflow'].includes(action);
  const role = { primary: '主平台', secondary: '协作平台', unset: '暂不指定' };
  const profile = action === 'profile' || action === 'undoProfile';
  const p = view.proposal;
  return <div className={s.page}>
    <h3>采用后会有什么变化</h3>
    {action === 'add' && command.change.action === 'add' &&
      <p>{platform(command.change.platform)} · {command.change.account} 将沿用当前品牌定稿。</p>}
    {command.change.action === 'add' && limit(command.change.platform)}
    {command.change.action === 'profile' && 'suggest' in command.change.profile && <p>来源 · 模拟建议</p>}
    {profile && <p>只改账号资料和后续新稿的默认分工，现有目标保持不变。</p>}
    {action === 'brand' && p?.fields && removedFields(view.fields, p.fields, '品牌 · ')}
    {p?.fields?.map(f => {
      const old = view.fields.find(x => x.step === f.step && x.field === f.field)?.value;
      return old === f.value ? null : <p key={f.step + f.field}>品牌 · {f.title}　{old || '留空'} → {f.value || '留空'}</p>;
    })}
    {switching && <p>品牌将新增一版定位。沿用账号一起更新，未确认的账号保持原文，暂停新开作。</p>}
    {p?.body && <details><summary>核对新报告正文</summary><ReportText body={p.body}/></details>}
    {!!p?.textEdited?.length && <p>报告里有些内容没有同步修改，写稿时以上面确认的内容为准。</p>}
    {p?.needsReview && <p>部分字段无法对应到报告，请核对正文。写稿时以确认的字段为准。</p>}
    {view.affected?.map(row => {
      const ac = view.accounts.find(x => x.id === row.accountId)!;
      const selected = 'accountId' in command.change && command.change.accountId === ac.id;
      const binding = command.change.action === 'bind' ? command.change : null;
      const retained = binding ? binding.overrides : switching ? ac.overrides : undefined;
      const unchanged = binding?.mode === 'independent' && !binding.overrides && ac.mode === 'independent';
      return <section className={s.field} key={row.accountId}>
        <b>{platform(ac.platform)} · {ac.name}</b>
        {profile && selected && <>
          {p?.name && p.name !== ac.name && <p>名称　{ac.name} → {p.name}</p>}
          {p?.bio !== undefined && p.bio !== ac.bio && <p>简介　{ac.bio || '留空'} → {p.bio || '留空'}</p>}
          {p?.assignment && p.assignment !== ac.assignment && <p>分工　{role[ac.assignment]} → {role[p.assignment]}</p>}
          {p?.directions && p.directions.join() !== ac.directions.join() && <p>适用方向 · {p.directions.map(key =>
            view.fields.find(f => f.step + '.' + f.field === key)?.title || key).join('、') || '暂不指定'}</p>}
        </>}
        {profile && !selected && <p>{action === 'undoProfile' ? '一并恢复原分工' : '改为协作平台'}</p>}
        {restoring && row.conflict && <p>定位有冲突，请稍后单独核对。</p>}
        {!profile && <p>{!row.apply ? '内容不变，确认前不能开新稿' : row.mode && modes[row.mode]}</p>}
        {(switching || unchanged) && row.apply && row.mode === 'independent' &&
          <p>内容不变，继续用本账号定稿。{unchanged && '确认后，这份定位可用于新稿。'}</p>}
        {row.apply && row.mode === 'adapt' && retained && 'fields' in retained && <>
          {retained.fields.map(f => <p key={f.step + f.field}>
            {row.fields?.find(k => k.step === f.step && k.field === f.field)?.title ?? f.field}　保留本平台内容 · {f.value || '留空'}</p>)}
          {!!retained.paragraphs?.length && <p>保留本平台改过的报告段落。</p>}
        </>}
        {action === 'brand' && row.apply && row.fields && removedFields(ac.fields, row.fields)}
        {row.apply && row.fields?.map(f => {
          const old = ac.fields.find(x => x.step === f.step && x.field === f.field)?.value;
          return old === f.value ? null : <p key={f.step + f.field}>{f.title}　{old || '留空'} → {f.value || '留空'}</p>;
        })}
        {row.apply && row.body && <details><summary>核对平台正文</summary>
          <ReportText body={row.body}/></details>}
        {row.needsReview && <small>部分字段无法对应到报告，请核对正文。写稿时以确认的字段为准。</small>}
        {!!row.textEdited?.length && <small>报告里有些内容没有同步修改，写稿时以上面确认的内容为准。</small>}
      </section>;
    })}
    {!!view.drafts.length && <p>正在修改的草稿 · {view.drafts.length} 份，采用后请逐份核对依据。</p>}
    {!profile && action !== 'add' && view.goals.some(g => switching || view.affected?.some(row =>
      view.accounts.some(ac => ac.id === row.accountId && ac.platform === g.platform))) && <p>开新稿前，相关平台还要重新确认目标。每周数字和原计划都保留。</p>}
    <div className={s.actions}><button onClick={cancel}>取消</button>
      <button className={s.primary} onClick={confirm}>{restoring ? '确认定稿为新版' : '确认采用'}</button></div>
  </div>;
}
