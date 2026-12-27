'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useState } from 'react';
import { MAX_PREFERRED, type VoiceProfile, type VoiceVersion } from '@/lib/voice/format';
import { VoiceProfileCard } from './voice-profile-card';
import styles from './my-voice.module.css';

// Isolated G4b preview. No production route, storage or model client.
type Sample = { id: string; filename: string; contentVersion: number; accessRevision: string };
type Grant = { shared: boolean; targets: Record<string, string> };
type Version = VoiceVersion & Grant;
type Choice = { documentId: string; contentVersion: number; accessRevision: string };
type Sentence = { original: string; rewrite: string; shorter: string };
type Preview = Grant & { replaces: boolean; material: { documentId: string; filename: string; truncated: boolean }[] };
export type SelectedState = { revision: number; enabled: boolean; needsUpdate: boolean; documents: Sample[];
  confirmed: Version | null; latest: Version | null; history: Version[] };
export type VoiceAction =
  | { kind: 'generate'; chosen: Choice[] }
  | { kind: 'adopt' | 'edit' | 'restore'; id: string; profile: VoiceProfile }
  | { kind: 'discard' | 'delete'; id: string }
  | { kind: 'enable'; enabled: boolean };
type Props = {
  scopeKey: string;
  state: SelectedState;
  accountNames: Record<string, string>;
  preview: (chosen: Choice[]) => Promise<Preview>;
  compare: (version: Version) => Sentence;
  submit: (action: VoiceAction, revision: number) => Promise<void>;
};

export function SelectedVoice(props: Props) {
  const { state } = props;
  const key = JSON.stringify([props.scopeKey, state.revision, state.latest?.id, state.latest?.status,
    state.documents.map(d => [d.id, d.accessRevision, d.contentVersion])]);
  return <Selection key={key} {...props} />;
}

function Selection({ state, accountNames, preview, submit, compare }: Props) {
  const [ids, setIds] = useState<string[]>([]);
  const [plan, setPlan] = useState<Preview>();
  const [restore, setRestore] = useState<Version>();
  const [deleting, setDeleting] = useState(false);
  const [short, setShort] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const current = state.confirmed;
  const draft = state.latest?.status === 'draft' ? state.latest : null;
  const candidate = draft ?? restore;
  const example = candidate && compare(candidate);
  const choices = state.documents.filter(d => ids.includes(d.id)).map(({ id, contentVersion, accessRevision }) =>
    ({ documentId: id, contentVersion, accessRevision }));
  const scope = (grant: Grant) => grant.shared ? '本品牌共用稿和各账号' :
    Object.keys(grant.targets).map(id => accountNames[id] ?? grant.targets[id]).join('、');
  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError('');
    try { await work(); return null; } catch {
      setPlan(undefined);
      const message = '未能完成操作，请刷新后核对文章和使用范围。';
      setError(message);
      return message;
    } finally { setBusy(false); }
  }
  const send = (action: VoiceAction) => run(() => submit(action, state.revision));
  return <div className={styles.root}>
    <section className={styles.panel}>
      <div className={styles.cardHead}>
        <h2>我的文风</h2>
        <label className={styles.switch}><input type="checkbox" checked={state.enabled} disabled={busy || !!candidate}
          onChange={event => void send({ kind: 'enable', enabled: event.target.checked })} />写稿时使用我的文风</label>
      </div>
      <p className={styles.hint}>本机演示 · 使用示例文章，不扣积分。只有确认后才会更换当前画像。</p>
      {!state.enabled && <p role="status" className={styles.note}>已停用，画像和文章仍保留。</p>}
      {state.needsUpdate && <p role="status" className={styles.note}>来源有变化，画像需要更新。你仍可以继续使用当前版。</p>}
      {error && <p role="alert" className={styles.warn}>{error}</p>}
    </section>
    {!state.latest && !restore && <section className={styles.panel}>
      <h2>选择你写的文章</h2>
      <p className={styles.hint}>只学习勾选的文章，最多 {MAX_PREFERRED} 篇。参考资料和未授权的文章不会出现在这里。</p>
      <ul className={styles.docs}>{state.documents.map(d => <li key={d.id}><label>
        <input type="checkbox" disabled={busy || (!ids.includes(d.id) && ids.length >= MAX_PREFERRED)} checked={ids.includes(d.id)}
          onChange={event => { setPlan(undefined); setIds(event.target.checked ? [...ids, d.id] : ids.filter(id => id !== d.id)); }} />
        <span>{d.filename}</span></label></li>)}</ul>
      {!state.documents.length && <p className={styles.note}>暂无已授权的自写文章。</p>}
      {plan && <div className={styles.note} role="status">
        <p>实际入选 {plan.material.length} 篇 · {scope(plan)}</p>
        {plan.material.map(m => <p key={m.documentId}>{m.filename}（{m.truncated ? '只读开头部分，已截断' : '全文'}）</p>)}
        {plan.replaces && <p>采用后会替换本人当前文风。</p>}
      </div>}
      <div className={styles.actions}>
        {plan ? <>
          <button className={styles.primary} disabled={busy} onClick={() => void send({ kind: 'generate', chosen: choices })}>生成文风草稿</button>
          <button disabled={busy} onClick={() => setPlan(undefined)}>返回选择</button>
        </> : <button className={styles.primary} disabled={busy || !choices.length}
          onClick={() => void run(async () => setPlan(await preview(choices)))}>预览所选文章（{choices.length}）</button>}
      </div>
    </section>}
    {state.latest?.status === 'generating' && <p role="status">正在生成文风草稿…</p>}
    {state.latest && ['stale', 'failed'].includes(state.latest.status) && <div className={styles.actions}>
      <p className={styles.warn}>这份草稿已不可用，当前画像没有变化。</p>
      <button disabled={busy} onClick={() => void send({ kind: 'discard', id: state.latest!.id })}>放弃草稿</button>
    </div>}
    {candidate && example && <section className={styles.panel}>
      <h2>同一句话，换个说法</h2>
      <dl className={styles.fields}>
        <div><dt>原句</dt><dd>{example.original}</dd></div>
        <div><dt>改写演示</dt><dd aria-live="polite">{short ? example.shorter : example.rewrite}</dd></div>
      </dl>
      <div className={styles.actions}><button aria-pressed={short} onClick={() => setShort(!short)}>{short ? '看原改写' : '再短一点'}</button></div>
      <p className={styles.note}>采用后会替换本人当前文风。可用于{scope(candidate)}和本人自由对话。
        {!state.enabled && '全局开关仍将保持关闭。'}</p>
      {restore && <p className={styles.hint}>第 {restore.version} 版 · {restore.profile?.tone}</p>}
      {restore?.profile && <div className={styles.actions}>
        <button className={styles.primary} disabled={busy}
          onClick={() => void send({ kind: 'restore', id: restore.id, profile: restore.profile! })}>确认恢复为新版</button>
        <button disabled={busy} onClick={() => setRestore(undefined)}>取消</button>
      </div>}
    </section>}
    {draft && <VoiceProfileCard version={draft} title="文风草稿" busy={busy}
      onConfirm={profile => void send({ kind: 'adopt', id: draft.id, profile })} onDelete={() => void send({ kind: 'discard', id: draft.id })} />}
    {current && <VoiceProfileCard version={current} title="当前文风" busy={busy || !!candidate}
      onConfirm={profile => void send({ kind: 'edit', id: current.id, profile })} />}
    {current && !candidate && <div className={styles.actions}>
      {!deleting ? <button className={styles.danger} disabled={busy} onClick={() => setDeleting(true)}>删除当前画像</button> : <>
        <span className={styles.hint}>只删除第 {current.version} 版，保留文章，不自动切换到旧版。</span>
        <button className={styles.danger} disabled={busy} onClick={() => void send({ kind: 'delete', id: current.id })}>确认删除</button>
        <button disabled={busy} onClick={() => setDeleting(false)}>取消</button>
      </>}
    </div>}
    {!candidate && !state.latest && !!state.history.length && <section className={styles.panel}>
      <h2>历史版本</h2>
      {state.history.map(v => <div className={styles.actions} key={v.id}>
        <button disabled={busy} onClick={() => setRestore(v)}>预览第 {v.version} 版</button>
        <span className={styles.hint}>{v.profile?.tone}</span>
      </div>)}
    </section>}
  </div>;
}
