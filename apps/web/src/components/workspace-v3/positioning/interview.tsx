/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
"use client";
import { displayDate } from '../display-date';
import { useRef, useState } from 'react';
import { trpc } from '@/trpc/client';
import { profileTabHref } from '@/lib/profile-tabs';
import { FirstGoal } from './first-goal';
import { FirstPlan } from './first-plan';
import { questions } from './questions';
import styles from './interview.module.css';

type Question = typeof questions[number];
type Action = Parameters<ReturnType<typeof trpc.positioningTrial.advance.useMutation>['mutateAsync']>[0]['action'];

function Answer({ item, value, busy, submit, cancel }: {
  item: Question; value: string; busy: boolean; submit: (value: string) => void; cancel?: () => void;
}) {
  const [again, setAgain] = useState(false);
  const [text, setText] = useState(value);
  const toggle = (choice: string) => {
    if (item.field !== 'resources') return setText(choice);
    const selected = text.split('、').filter(Boolean);
    setText((selected.includes(choice) ? selected.filter(x => x !== choice) : [...selected, choice]).join('、'));
  };
  return (
    <form className={styles.question} onSubmit={event => { event.preventDefault(); if (text.trim()) submit(text.trim()); }}>
      <label htmlFor="trial-answer">{again ? item.again : item.ask}</label>
      <div className={styles.choices}>{item.options.map(choice =>
        <button key={choice} type="button" disabled={busy} aria-pressed={text.split('、').includes(choice)}
          onClick={() => toggle(choice)}>{choice}</button>)}</div>
      <textarea id="trial-answer" maxLength={300} rows={3} disabled={busy} value={text}
        readOnly={item.field === 'platform'} placeholder="也可以用自己的话说" onChange={e => setText(e.target.value)}/>
      <div className={styles.choices}>
        <button type="submit" disabled={busy || !text.trim()} className={styles.primary}>保存并继续</button>
        <button type="button" onClick={() => setAgain(!again)}>换个问法</button>
        {cancel && <button type="button" onClick={cancel}>取消修改</button>}
      </div>
    </form>
  );
}

export function InterviewEntry() {
  const [open, setOpen] = useState(false);
  return open ? <Interview/> :
    <button className={styles.primary} onClick={() => setOpen(true)}>体验定位到目标 · Instagram</button>;
}

function Interview() {
  const query = trpc.positioningTrial.read.useQuery(undefined, { refetchOnMount: 'always', retry: false });
  const state = query.data;
  const [edit, setEdit] = useState<Question>();
  const [error, setError] = useState('');
  const [ask, setAsk] = useState<number | null>(null);
  const utils = trpc.useUtils();
  const mutation = trpc.positioningTrial.advance.useMutation({ retry: false });
  const pending = useRef(false);
  const quote = trpc.runtime.reportAvailable.useQuery(undefined, { enabled: state?.phase === 'quote', retry: false });
  if (!state && query.isError) return <button onClick={() => void query.refetch()}>暂时读不到进度，点此重试</button>;
  if (!state) return <p role="status">正在核对定位进度…</p>;
  const { phase, answers, report, facts, strategy, paid, timeZone } = state;
  const busy = mutation.isPending || query.isFetching || query.isError;
  const apply = async (action: Action) => {
    if (pending.current) return false;
    pending.current = true;
    setError('');
    try {
      const next = await mutation.mutateAsync({ revision: state.revision, action });
      utils.positioningTrial.read.setData(undefined, next);
      setEdit(undefined);
      return true;
    } catch (cause) {
      const code = cause instanceof Error ? cause.message : '';
      if (code === 'REPORT_PRICE_CHANGED' || code === 'REPORT_DAILY_LIMIT') void quote.refetch();
      setError(code === 'REPORT_PRICE_CHANGED' ? '报价变了，请核对新价格再确认。'
        : code === 'REPORT_DAILY_LIMIT' ? '今天的免费报告名额已满。'
        : '还没确认保存结果，请重新读取进度后再继续。');
      return false;
    } finally { pending.current = false; }
  };
  const save = async (action: Action) => { if (!await apply(action)) throw new Error('TRIAL_NOT_CONFIRMED'); };
  const current = edit ?? questions.find(q => !answers[q.field]);
  const price = quote.data?.priceCredits;
  const next = (label: string) => <button disabled={busy} className={styles.primary}
    onClick={() => void apply({ kind: 'next' })}>{label}</button>;
  const diagnosis = <section className={styles.block}>
    <h3>可行性与平台</h3>
    <p>想要{answers.goal}，先看「{answers.assets}」能否支撑持续更新。仅凭访谈还不能判断收益。</p>
    <p>建议先试 Instagram。图片和短视频都能展示{answers.niche}，便于观察{answers.audience}对哪类内容感兴趣。</p>
  </section>;
  return (
    <section className={styles.shell}>
      <aside>
        <h2>定位清单 · {Object.keys(answers).length}/7</h2>
        {questions.map(q => <button key={q.field} disabled={!answers[q.field] || busy || phase === 'plan' || phase === 'done'}
          aria-current={current === q ? 'step' : undefined} onClick={() => { setEdit(q); setAsk(null); }}>
          {q.label}<span>{answers[q.field] || '待回答'}</span></button>)}
      </aside>
      <div className={styles.main}>
        <p className={styles.notice}>模拟体验 · 单账号 · 不扣积分。示例作答保留 24 小时，请勿填写私人资料。</p>
        {query.isFetching && <p role="status">正在核对最新进度…</p>}
        {query.isError && <p role="alert">更新失败，已保留输入。<button onClick={() => void query.refetch()}>重新读取进度</button></p>}
        {error && <div role="alert">{error} <button onClick={() => { setError(''); void query.refetch(); }}>重新读取</button></div>}
        {mutation.isPending && <p role="status">正在保存，请稍候…</p>}
        {state.stale && <p role="status">之前的报告已过期，重新确认后才能启用目标。</p>}
        {current ? <Answer key={current.field} item={current} value={answers[current.field] ?? ''} busy={busy}
          submit={text => void apply({ kind: 'answer', field: current.field, text })} cancel={edit ? () => setEdit(undefined) : undefined}/>
          : phase === 'interview' ? next('七项已核对，进入诊断')
          : phase === 'diagnosis' ? <>
            {diagnosis}
            <section className={styles.block}><h3>对标方向 · {answers.benchmark}</h3>
              <p>三个模拟对标账号用于核对流程，没有抓取真实数据。</p>
              <ul><li>甜点小屋 · 客群接近</li><li>周末烤箱 · 品类接近</li><li>街角花房 · 同为本地庆典服务</li></ul>
            </section>
            {next('认可诊断，查看定位')}
          </> : phase === 'positioning' ? <>
            <h3>一句话定位</h3><p>在 Instagram 给{answers.audience}介绍{answers.niche}。</p>
            {next('确认这版定位')}
          </> : phase === 'quote' ? <>
            <h3>生成定位报告</h3>
            <p>免费可看诊断、理由和一条只读样例。执行方案、制作与带练需订阅。</p>
            {typeof price !== 'number' ? <button onClick={() => void quote.refetch()}>重新读取报价</button>
              : ask === null ? <button disabled={busy} className={styles.primary} onClick={() => setAsk(price)}>模拟生成 · {price} 积分</button>
              : <div className={styles.choices}>
                <button disabled={busy} className={styles.primary}
                  onClick={() => { setAsk(null); void apply({ kind: 'generate', acceptedCredits: ask }); }}>确认模拟扣 {ask} 积分</button>
                <button disabled={busy} onClick={() => setAsk(null)}>取消</button>
              </div>}
          </> : report && <>
            {phase === 'report' || phase === 'final' ? <>
              <h3>{report.statement}</h3>{diagnosis}
              <p>只读选题样例 · {report.sample}</p>
              <p className={styles.notice}>已模拟扣 {report.cost} 积分。重新打开不会重复扣费。</p>
            </> : null}
            {!paid && <>
              <p>内容规划、运营手册、变现路径、见效时间及待验证假设，订阅后开放。</p>
              <a href={profileTabHref('subscription')} target="_blank" rel="noopener noreferrer">查看会员方案</a>
              <button onClick={() => void query.refetch()}>重新核对会员资格</button>
            </>}
            {strategy && <p>{strategy.method}</p>}
            {paid && phase === 'report' && <button className={styles.primary} disabled={busy}
              onClick={() => void apply({ kind: 'finalize', versionId: report.id })}>确认这版报告</button>}
            {phase === 'final' && <p role="status">定位已定稿。</p>}
            {phase === 'final' && facts && <FirstGoal summary={facts} businessId={facts.businessId} subscribed={paid}
              positioningVersionId={report.id} currentVersionId={report.id} platform="instagram" timeZone={timeZone}
              accept={input => save({ kind: 'goal', input })}/>}
            {phase === 'plan' && facts && strategy && <FirstPlan summary={facts} businessId={facts.businessId} subscribed={paid}
              positioningVersionId={report.id} goalVersion={facts.goals[0]!.version} platform="instagram" directions={strategy.directions}
              firstTitle={report.sample} save={input => save({ kind: 'plan', input })}/>}
            {phase === 'done' && facts && <p role="status">已确认 {facts.slots.length} 个模拟计划位。
              {facts.slots[0] && <>第一条 · {displayDate(facts.slots[0].plannedOn)} {facts.slots[0].title}</>}</p>}
          </>}
      </div>
    </section>
  );
}
