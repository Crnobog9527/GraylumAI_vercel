/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useEffect, useRef } from 'react';
import { fieldMeta, fieldOrigin, fieldState } from '@/components/opc/capture-state';
import { review } from './model';
import type { Edit, Session } from './use-interview';
import s from './coach.module.css';

const origins = { user: '我改的', capture: '对话记下', proposal: '教练建议', unknown: '待核对' };

export function Notes({ session, confirmBlocked, verify }: { session: Session; confirmBlocked?: boolean; verify?: () => Promise<boolean> }) {
  const { edit, notesDisabled: disabled, done, unsaved, busy, data, modify, send, resolve, confirm, live } = session;
  const { draft, log, stepId } = data!;
  const { info, signal, progress, ready, problems } = review(draft, stepId);
  const missing = progress.missingRequired;
  const version = draft.snapshot.steps[stepId]!.version;
  const quotes = log.messages.filter(m => m.text);
  const start = (field: string, text: string, defer = false) =>
    modify({ field, text, version, defer, requestId: crypto.randomUUID() });
  const locked = disabled || !!edit;
  const receipt = useRef<HTMLDivElement>(null);
  const wasDone = useRef(done);
  useEffect(() => {
    if (done && !wasDone.current) receipt.current?.scrollIntoView({ block: 'center' });
    wasDone.current = done;
  }, [done]);
  return <section className={s.panel} id="coach-notes" aria-label="我的笔记">
    <div className={s.row}><b>我的笔记</b><small>{info.schema.length - missing.length} / {info.schema.length} 项</small></div>
    {!done && <a className={s.back} href="#coach-dialogue">回到对话</a>}
    <p className={s.hint}>{done ? '已确认这一步' : missing.length ? '还缺' + missing.map(m => m.title).join('、')
      : progress.updates ? '请先处理下面的更新。' : '逐项看看，特别留意标着「待核对」的内容。'}</p>
    {info.schema.map(field => {
      const { id, title } = field;
      const value = info.values?.[id];
      const meta = fieldMeta(info, id);
      const update = meta.suggestion;
      const withdrawn = meta.withdrawn;
      const state = fieldState(value);
      const empty = state === 'missing';
      return <article className={s.field} key={id}>
        <div className={s.row}><b>{title}</b>
          <small>{done || state === 'confirmed' ? '已确认' : empty ? '待补充' : state === 'deferred' ? '已暂缓'
            : origins[fieldOrigin(field, meta)]}
            {!done && signal.needsLookFieldIds.includes(id) && ' · 待核对'}</small>
        </div>
        {!empty && <p>{value?.value}</p>}
        {problems.some(p => p.fieldId === id && p.reason === 'non_answer') && <small>请写下具体内容，或注明暂缓原因。</small>}
        {!done && (edit?.field === id
          ? <Editor session={session} edit={edit} title={title} latest={version} />
          : <div className={s.links}>
            <button type="button" disabled={locked} onClick={() => start(id, value?.value ?? '', state === 'deferred')}>
              {empty ? '我来写' : '修改'}</button>
            {empty && quotes.length > 0 && <details><summary>引用我说过的话</summary>
              {quotes.map(m => <button key={m.seq} type="button" disabled={locked}
                onClick={() => start(id, m.text)}>「{m.text}」</button>)}
            </details>}
            {empty && log.messages.length > 0 && <button type="button" disabled={locked || !!session.paused}
              onClick={() => {
                send('请接着问我关于「' + title + '」的问题。', undefined, 'ask');
                document.getElementById('coach-dialogue')?.scrollIntoView({ block: 'start' });
              }}>
              让教练接着问 · 消耗积分</button>}
          </div>)}
        {!done && update && <div className={s.update}>
          <p>待核对的新建议</p><p>{update.value}</p>
          <PauseWarning session={session} />
          <div className={s.links}>
            <button type="button" disabled={locked} onClick={() => resolve(id, update, 'ignore')}>保留原文</button>
            <button type="button" disabled={locked} onClick={() => resolve(id, update, 'accept')}>采用新建议</button>
          </div>
        </div>}
        {!done && withdrawn && <div className={s.update}>教练已撤回「{withdrawn.value}」
          <button type="button" disabled={locked} onClick={() => resolve(id, withdrawn, 'dismiss')}>知道了</button></div>}
      </article>;
    })}
    {!live && !edit && <div role="status">{busy || session.problem}</div>}
    {done && <div ref={receipt} className={s.update}>
      {unsaved ? <>
        <p role="alert">这一步已经确认，但本页的修改未保存。请复制保留。</p>
        <label>未保存的{info.schema.find(f => f.id === unsaved.field)?.title ?? '笔记'}
          <textarea readOnly rows={3} value={unsaved.text} />
        </label>
      </> : <p role="status">已确认这一步，笔记已保存。</p>}
    </div>}
    {ready && !edit && (session.paused || (!live && !session.blocked)) && <div id="coach-confirm" className={s.update}>
      <PauseWarning session={session} />
      {confirmBlocked ? <p>请先核对对标来源，回到当前步骤后确认。</p> : session.canConfirm ? <button type="button" disabled={disabled} className={s.primary}
      onClick={() => confirm(verify)}>核对无误，确认这一步</button>
        : <p>七项已齐。确认服务尚未接入，暂不能确认。</p>}</div>}
  </section>;
}

export function PauseWarning({ session }: { session: Session }) {
  if (session.changed || session.done) return null;
  return <p className={s.hint}>{session.paused ? '保存、采用更正或确认后，原回复无法继续。'
    : '若教练回复刚在其他窗口暂停，此操作会结束该回复。'}已保存的回复按原规则扣积分，没交付的不扣。</p>;
}

function Editor({ session, edit, title, latest }: { session: Session; edit: Edit; title: string; latest: number }) {
  const { notesDisabled: disabled, modify, save } = session;
  const stale = latest !== edit.version;
  const update = (next: Partial<Edit>) => modify({ ...edit, ...next, requestId: crypto.randomUUID() });
  return <div className={s.editor}>
    {stale && <p role="alert">其他窗口改过笔记。上面是最新内容，下面保留了你的输入。</p>}
    <textarea aria-label={title} rows={3} value={edit.text} disabled={session.busy === '正在保存笔记…'}
      onChange={e => update({ text: e.target.value })} />
    <label><input type="checkbox" checked={edit.defer} disabled={session.busy === '正在保存笔记…'}
      onChange={e => update({ defer: e.target.checked })} />
      暂缓这一项，请在上面说明原因</label>
    <PauseWarning session={session} />
    {!stale && session.problem ? <small role="alert">{session.problem}</small>
      : <small>{edit.text.length} / 400 字 · 保存不会发起新对话</small>}
    <div className={s.links}>
      {stale ? <button type="button" disabled={disabled} onClick={() => update({ version: latest })}>对照后保留我的输入</button>
        : <button type="button" className={s.primary} disabled={disabled || !edit.text.trim() || edit.text.length > 400}
          onClick={save}>保存笔记</button>}
      <button type="button" disabled={disabled} onClick={() => modify()}>取消修改</button>
    </div>
  </div>;
}
