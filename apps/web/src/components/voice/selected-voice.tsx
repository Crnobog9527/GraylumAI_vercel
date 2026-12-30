'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useEffect, useRef, useState } from 'react';
import { MAX_PREFERRED, type VoiceProfile, type VoiceVersion } from '@/lib/voice/format';
import { Conversations } from '../assistant-preview/panel';
import { VoiceCoach } from './voice-coach';
import { VoiceProfileCard } from './voice-profile-card';
import styles from './my-voice.module.css';

// Selection is opt-in and grouped by brand. Only the local preview can simulate a draft.
type Sample = Grant & { businessId?: string; id: string; filename: string; contentVersion: number; accessRevision: string };
type Grant = { shared: boolean; targets: Record<string, string> };
type Version = VoiceVersion & Grant & { businessId?: string | null; mode?: string };
type Choice = { documentId: string; contentVersion: number; accessRevision: string };
type Sentence = { original: string; rewrite: string; shorter: string };
type Preview = Grant & { replaces: boolean; skipped: { documentId: string; filename: string; reason: 'limit' | 'empty' }[];
  material: { documentId: string; filename: string; truncated: boolean }[] };
type HiddenVersion = Pick<Version, 'id' | 'version'>;
export type SelectedState = { revision: number; enabled: boolean; needsUpdate: boolean; documents: Sample[];
  brands?: {id:string;name:string}[];
  confirmed: Version | null; latest: Version | null; history: Version[]; archived?: HiddenVersion[]; revoked?: HiddenVersion[] };
export type VoiceAction =
  | { kind: 'generate'; chosen: Choice[]; businessId:string }
  | { kind: 'adopt' | 'edit' | 'restore'; id: string; profile: VoiceProfile }
  | { kind: 'discard' | 'delete'; id: string }
  | { kind: 'enable'; enabled: boolean };
type Props = {
  actor?: string; scopeKey: string;
  state: SelectedState;
  accountNames: Record<string, string>;
  preview: (chosen: Choice[], businessId:string) => Promise<Preview>;
  compare: (version: Version) => Sentence;
  submit: (action: VoiceAction, revision: number) => Promise<void>;
};

export function SelectedVoice(props: Props) {
  const { state } = props;
  const key = JSON.stringify([props.scopeKey, state.confirmed?.id, state.latest?.id, state.latest?.status]);
  const selection = <Selection key={key} {...props} />;
  if (!props.actor) return selection;
  const access = JSON.stringify([props.actor,props.scopeKey,state.enabled,state.needsUpdate,
    state.confirmed?.businessId,state.revoked?.map(v=>v.id),state.archived?.map(v=>v.id)]);
  return <Conversations key={access}>{selection}</Conversations>;
}

function Selection({ actor, scopeKey, state, accountNames, preview, submit, compare }: Props) {
  const brandKey = 'voice:selected-brand:' + scopeKey;
  const [brand, choose] = useState(() => {
    try { return sessionStorage.getItem(brandKey) ?? ''; }
    catch { return ''; }
  });
  const brands = state.brands ?? [];
  const businessId = brands.find(b=>b.id===brand)?.id ?? state.documents[0]?.businessId ?? brands[0]?.id ?? '';
  const documents = state.documents.filter(d=>!d.businessId || d.businessId===businessId);
  const brandName = (id?:string|null) => brands.find(b=>b.id===id)?.name;
  const [ids, setIds] = useState<string[]>([]);

  const [savedPlan, setPlan] = useState<{ key: string; data: Preview }>();
  const [restore, setRestore] = useState<Version>();
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState<string>();
  const [short, setShort] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ action: string; message: string }>();
  const historyButton = useRef<HTMLButtonElement | null>(null);
  const previewCard = useRef<HTMLDivElement>(null);
  const current = state.confirmed;
  const draft = state.latest?.status === 'draft' ? state.latest : null;
  const candidate = draft ?? restore;
  const example = candidate && compare(candidate);
  const choices = documents.filter(d => ids.includes(d.id)).map(({ id, contentVersion, accessRevision }) =>
    ({ documentId: id, contentVersion, accessRevision }));
  const planKey = JSON.stringify([state.revision, businessId, choices]);
  const plan = savedPlan?.key === planKey ? savedPlan.data : undefined;
  const hidden = [
    ...(state.archived ?? []).map(v => ({ ...v, reason: '所属品牌已归档' })),
    ...(state.revoked ?? []).map(v => ({ ...v, reason: '文章授权已撤回' })),
  ];
  const locked = busy || editing || !!deleting;
  const reason = editing ? '先保存或取消当前修改。' : restore ? '先结束历史版本预览。' : draft ? '先处理这份草稿。' : '';
  const scope = (grant: Grant) => grant.shared ? '本品牌共用稿、本品牌各账号' :
    Object.keys(grant.targets).map(id => accountNames[id] ?? grant.targets[id]).join('、');
  const restricted = documents.filter(d => !d.shared && plan?.material.some(m => m.documentId === d.id));
  useEffect(() => {
    if (restore) {
      previewCard.current?.focus({ preventScroll: true });
      previewCard.current?.scrollIntoView({ block: 'start' });
    } else {
      historyButton.current?.focus();
      historyButton.current = null;
    }
  }, [restore]);

  async function run(action: string, work: () => Promise<void>) {
    setBusy(true);
    setFailure(undefined);
    try {
      await work();
    } catch (error) {
      const stale = error instanceof Error && /VOICE_(STALE|REVISION_CONFLICT|VERSION_GONE)/.test(error.message);
      if (stale) setPlan(undefined);
      const message = error instanceof Error && /MEMBERSHIP_REQUIRED/.test(error.message) ? '会员已到期，仍可停用或删除文风。' :
        error instanceof Error && /VOICE_(GRANT_BUSY|PENDING_RESULT)/.test(error.message) ? '授权或文风正在更新，请重新读取。' :
        stale ? '文章、使用范围或版本有变化，请重新核对。' :
        action === 'preview' ? '未能核对文章，请重试。' : '未能确认操作结果，请重试。';
      setFailure({ action, message: message + (['edit', 'adopt', 'discard'].includes(action) ? '你填写的内容还在。' : '') });
    } finally { setBusy(false); }
  }
  const send = (action: VoiceAction) => run(action.kind, () => submit(action, state.revision));
  const feedback = (...actions: string[]) => failure && actions.includes(failure.action) &&
    <p className={styles.warn} role="alert">{failure.message}</p>;
  function deletion(v: HiddenVersion, label: string, note: string) {
    if (deleting !== v.id) return <button className={styles.danger} disabled={locked} onClick={() => setDeleting(v.id)}>{label}</button>;
    return <>
      <span className={styles.hint}>只删除第 {v.version} 版，保留文章。{note}</span>
      <button className={styles.danger} disabled={busy} onClick={() => void run('delete', async () => {
        await submit({ kind: 'delete', id: v.id }, state.revision);
        setDeleting(undefined);
      })}>确认删除</button>
      <button disabled={busy} onClick={() => { setDeleting(undefined); setFailure(undefined); }}>取消</button>
      {feedback('delete')}
    </>;
  }
  const canPreview=actor && !candidate && !locked && !state.needsUpdate && !state.latest &&
    (!current || (state.enabled && current.businessId===businessId && current.profile));
  return <div className={styles.root} style={canPreview?{maxWidth:'none'}:undefined}>
    <section className={styles.panel}>
      <div className={styles.cardHead}>
        <h2>我的文风</h2>
        <label className={styles.switch}><input type="checkbox" checked={state.enabled} disabled={locked || !!candidate}
          onChange={event => void send({ kind: 'enable', enabled: event.target.checked })} />{current ? '写稿时使用我的文风' : '确认文风后用于写稿'}</label>
      </div>
      <p className={styles.hint}>本机模拟生成 · 仅统计所选文章并摘取原句，不扣积分。确认后才会更换当前文风，旧稿不变。</p>
      {current && <p>当前文风 · {brandName(current.businessId) ?? '原有文风'}</p>}
      {candidate && <p>预览文风 · {brandName(candidate.businessId) ?? '原有文风'}</p>}
      {reason && <p className={styles.note} role="status">{reason}</p>}
      {!current && <p className={styles.note}>目前没有可用的文风，写稿时不会使用文风。</p>}
      {!state.enabled && current && <p role="status" className={styles.note}>已停用，当前文风和文章仍保留。</p>}
      {current && state.needsUpdate && <p className={styles.note}>来源有变化，当前文风需要更新。你仍可以继续使用当前版。</p>}
      {feedback('enable')}
    </section>
    {actor && canPreview && <VoiceCoach actor={actor} brand={businessId}
      source={JSON.stringify([current?.id,state.revision])} profile={current?.profile}/>}
    {state.latest?.status === 'generating' && <section className={styles.panel}><p role="status">正在生成文风草稿…</p></section>}
    {state.latest && ['stale', 'failed'].includes(state.latest.status) && <div className={styles.actions}>
      <p className={styles.warn}>这份草稿已不可用，当前文风没有变化。</p>
      <button disabled={locked} onClick={() => void send({ kind: 'discard', id: state.latest!.id })}>放弃草稿</button>
      {feedback('discard')}
    </div>}
    {candidate && example && <section className={styles.panel}>
      <h2>同一句话，换个说法</h2>
      <dl className={styles.fields}>
        <div><dt>原句</dt><dd>{example.original}</dd></div>
        <div><dt>改写演示</dt><dd aria-live="polite">{short ? example.shorter : example.rewrite}</dd></div>
      </dl>
      <div className={styles.actions}><button aria-pressed={short} onClick={() => setShort(!short)}>{short ? '看原改写' : '再短一点'}</button>
        {draft && <span className={styles.hint}>按生成时的草稿演示。</span>}
      </div>
      {draft && <p className={styles.note}>{current ? '采用后会替换本人当前文风。' : '采用后会成为当前文风。'}
        可用于{scope(draft)}、你的自由对话。{!state.enabled && '写稿开关仍将保持关闭。'}</p>}
    </section>}
    {restore?.profile && <div ref={previewCard} tabIndex={-1} role="region" aria-label="历史文风预览">
      <VoiceProfileCard version={restore} title={`预览第 ${restore.version} 版`} busy={busy} />
      <p className={styles.note}>恢复后将新增一版{current ? '并替换当前文风' : ''}，可用于{scope(restore)}、你的自由对话。
        {!state.enabled && '写稿开关仍将保持关闭。'}</p>
      <div className={styles.actions}>
        <button className={styles.primary} disabled={busy}
          onClick={() => void send({ kind: 'restore', id: restore.id, profile: restore.profile! })}>确认恢复为新版</button>
        <button disabled={busy} onClick={() => { setRestore(undefined); setFailure(undefined); }}>取消</button>
        {feedback('restore')}
      </div>
    </div>}
    {draft && <VoiceProfileCard version={draft} title="文风草稿" busy={busy} submitError={failure?.message}
      onConfirm={profile => void send({ kind: 'adopt', id: draft.id, profile })} onDelete={() => void send({ kind: 'discard', id: draft.id })} />}
    {current && !candidate && <>
      <VoiceProfileCard version={current} title="当前文风" busy={busy || !!deleting}
        submitError={failure?.action === 'edit' ? failure.message : ''}
        onEditingChange={value => { setEditing(value); setFailure(undefined); }}
        onConfirm={current.mode === 'legacy' ? undefined : profile => void send({ kind: 'edit', id: current.id, profile })} />
      <div className={styles.actions}>
        {deletion(current, '删除当前文风', '写稿不再使用文风，不自动切换到旧版。')}
      </div>
    </>}
    {!state.latest && !!state.history.length && <section className={styles.panel} hidden={!!restore}>
      <h2>历史版本</h2>
      {state.history.map(v => <div className={styles.actions} key={v.id}>
        <button disabled={locked} onClick={event => {
          historyButton.current = event.currentTarget;
          setShort(false);
          setRestore(v);
        }}>预览第 {v.version} 版</button>
        <span className={styles.hint}>{v.profile?.tone}</span>
      </div>)}
    </section>}
    {!state.latest && !restore && hidden.length > 0 && <section className={styles.panel}>
      <h2>暂不可用的文风</h2>
      <p className={styles.hint}>这里只显示版本号和原因。删除后无法恢复，不会切换到其他版本。</p>
      {hidden.map(v => <div className={styles.actions} key={v.id}>
        <span>第 {v.version} 版 · {v.reason}</span>
        {deletion(v, `删除第 ${v.version} 版`, '删除后无法恢复。')}
      </div>)}
    </section>}
    {!state.latest && !restore && <section className={styles.panel}>
      <h2>选择你写的文章</h2>
      <p className={styles.hint}>只学习勾选的文章，最多 {MAX_PREFERRED} 篇。参考资料和未授权的文章不会出现在这里。</p>
      {!!brands.length && <label>文章所属品牌 <select disabled={locked} value={businessId} onChange={e=>{
        try { sessionStorage.setItem(brandKey, e.target.value); }
        catch { /* Storage is optional. Keep selection usable in memory. */ }
        choose(e.target.value); setIds([]); setPlan(undefined); setFailure(undefined);
      }}>{brands.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label>}
      <ul className={styles.docs}>{documents.map(d => <li key={d.id}><label>
        <input type="checkbox" disabled={locked || (!ids.includes(d.id) && ids.length >= MAX_PREFERRED)} checked={ids.includes(d.id)}
          onChange={event => {
            setPlan(undefined);
            setFailure(undefined);
            setIds(event.target.checked ? [...ids, d.id] : ids.filter(id => id !== d.id));
          }} />
        <span>{d.filename}</span><small>{d.shared ? '本品牌共用' : '限用账号 · ' + scope(d)}</small></label></li>)}</ul>
      {!documents.length && <p className={styles.note}>暂无已授权的自写文章。</p>}
      {plan && <div className={styles.note} role="status">
        <p>将学习 {plan.material.length} 篇</p>
        <p>可用于{scope(plan)}、你的自由对话。</p>
        {restricted.map(d => <p key={d.id}>《{d.filename}》只允许用于以下账号 · {scope(d)}</p>)}
        {plan.material.map(m => <p key={m.documentId}>{m.filename}（{m.truncated ? '文章较长，只学习开头部分' : '全文'}）</p>)}
        {plan.skipped.map(m => <p key={m.documentId}>{m.filename}（未读入，{m.reason === 'limit' ? '超过容量上限' : '暂无正文'}）</p>)}
        {plan.replaces && <p>采用后会替换本人当前文风。</p>}
      </div>}
      <div className={styles.actions}>
        {plan ? <>
          <button className={styles.primary} disabled={locked} onClick={() => void send({ kind: 'generate', chosen: choices, businessId })}>生成文风草稿</button>
          <button disabled={locked} onClick={() => setPlan(undefined)}>返回选择</button>
        </> : <button className={styles.primary} disabled={locked || !choices.length}
          onClick={() => void run('preview', async () => setPlan({ key: planKey, data: await preview(choices,businessId) }))}>
          {busy ? '正在核对文章…' : `预览所选文章（${choices.length}）`}</button>}
        {feedback('preview', 'generate')}
      </div>
    </section>}
  </div>;
}
