"use client";
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useEffect, useState, useRef } from "react";
import Link from "next/link";
import { trpc } from "@/trpc/client";
import { RUNTIME_CHOICES_STALE_MS } from '@/lib/runtime-choices';
import { Button } from "@/components/ui/button";
import { createClient } from "@/lib/supabase";
import { CalendarDays, ChartNoAxesColumnIncreasing, Sparkles, Target, X } from 'lucide-react';
import { QueryNotice } from '@/components/opc/query-notice';
import { WorkspaceFrame } from "@/components/opc/workspace-frame";
import styles from './start-work.module.css';
import { WorkComposer, useFreeConversation } from '@/components/opc/work-composer';
import { ImageDropHint, useChatImages, useImageDrop } from '@/components/opc/composer-image';
import { CompareHost } from '@/components/fusion-compare/ComparePicker';
import { ComparePhoneEntry } from '@/components/fusion-compare/ComparePhoneEntry';
import { askCompare, COMPARE_ENTRY_PARAM } from '@/components/fusion-compare/compare-entry';
import { readStartEntry, retainedMatches, START_TEXT, type StartMode } from './start-entry';
import { grantOpeningIntent } from './[draftId]/opening-intent';
import { ProfileArchiveList } from '@/components/opc/profile-archive/ProfileArchiveList';
import { PROFILE_ARCHIVE_TEXT } from '@/components/opc/profile-archive/profile-archive';
import { READ_RETRY } from '@/trpc/read-retry';
import { OperationsCards } from './operations-cards';
import { StrategyCards } from './strategy-cards';
import { independentDrafts } from '@/components/opc/confirmed-drafts';
import { useProfileBusinesses } from '@/components/opc/profile-archive/profile-archive-api';
import { TopicsEmpty } from './topics-empty';
// The data review's name table, as the rail uses it: a platform is stored by its code (xiaohongshu) and shown by its name (小红书).
import { platformName } from '@/components/publish-monitor/labels';
type StartOperation={actorId:string;requestId:string;registration:string;mode:StartMode;businessId:string|null;businessName?:string};
type StartAccount={projectId:string;platform:string;account:string;businessName:string;strategyDraftId?:string|null;sourceVersionId?:string|null;pendingStrategyDraftId?:string|null;sourceVersion?:number;displayName?:string;profile?:Record<string,{value?:string;label?:string;status?:string}>|null;items:Array<{workItemId:string;sessionId:string;title:string}>};
const startOperationKey="opc-start-operation";
export default function PositioningHome() {
  const startLock=useRef(false);
  const autoIntent=useRef<string|null>(null);
  const [directEntry,setDirectEntry]=useState<StartMode|null>(null);
  // Only a complete entry (mode and intent) auto-starts; anything else shows the ordinary start page.
  useEffect(()=>{const entry=readStartEntry(location.search);setDirectEntry(entry?.intent?entry.mode:null);},[]);
  const free = useFreeConversation({ withReferences: true });
  // The first message's images (Owner 2026-12-14): sent from the conversation page, which takes them from this browser.
  const images = useChatImages(), drop = useImageDrop(images);
  // Arriving from the rail's "多模型对比" on a page without a message box (?compare=1): ask here, once the box below is ready.
  const compareOptions = trpc.fusionCompare.options.useQuery(undefined, { staleTime: 60_000, ...READ_RETRY });
  const compareAsked = useRef(false);
  useEffect(() => {
    if (compareAsked.current || !compareOptions.data || !new URLSearchParams(location.search).has(COMPARE_ENTRY_PARAM)) return;
    compareAsked.current = true;
    askCompare();
  }, [compareOptions.data]);
  const [skillId,setSkillId]=useState('');
  // Same Skill the composer would send: the chosen one, else the account default; not ready until the choices are loaded.
  const composerChoices=trpc.runtime.choices.useQuery(undefined,{staleTime:RUNTIME_CHOICES_STALE_MS,...READ_RETRY});
  const compareChoice=composerChoices.data?.skills.find(x=>skillId?x.moduleId===skillId:x.moduleId===composerChoices.data?.defaultSkill?.moduleId);
  const compareSkill={ready:Boolean(composerChoices.data&&(!(skillId||composerChoices.data.defaultSkill)||compareChoice)),
    skill:compareChoice?{kind:'skill' as const,moduleId:compareChoice.moduleId,revisionId:compareChoice.revisionId}:undefined};
  // The marketplace opens the start page with ?module=<id>: that Skill is chosen once the choices confirm it can run
  // (never swapped for another).
  const wantedModule=useRef<string|null>(null);
  useEffect(()=>{
    if(wantedModule.current===null)wantedModule.current=new URL(location.href).searchParams.get('module')??'';
    const wanted=wantedModule.current;
    // A member-only Skill the plan is below is never chosen from the address (the paywall is the composer's and the marketplace's job).
    if(wanted&&composerChoices.data?.skills.some(x=>x.moduleId===wanted&&!x.locked)){setSkillId(wanted);wantedModule.current='';}
  },[composerChoices.data]);
  const catalog = trpc.opc.catalog.useQuery(undefined,READ_RETRY),
    list = trpc.opc.list.useQuery(undefined,READ_RETRY),
    library = trpc.opc.library.useQuery({ search: "", from: null, to: null }),
    // The same read, with the same options, as the frame's rail (workspace-frame.tsx): one request, one answer for both.
    publishTools = trpc.publishMonitor.features.useQuery(undefined,{staleTime:300_000,...READ_RETRY}),
    start = trpc.opc.start.useMutation();
  const [methodDialog,setMethodDialog]=useState(false),
    [showSource,setShowSource]=useState(false),
    [intent,setIntent]=useState<'topics'|'content'|'position'|''>(''),
    [startInput,setStartInput]=useState(''),
    [recommendation,setRecommendation]=useState<'all'|'strategy'|'writing'|'operations'>('all'),
    [workReturn,setWorkReturn]=useState(''),
    [sourceAccount,setSourceAccount]=useState(''),
    [error, setError] = useState(""),
    [actorId,setActorId]=useState(""),
    [pendingStart,setPendingStart]=useState<StartOperation|null>(null);
  useEffect(()=>{const client=createClient();let alive=true;void client.auth.getUser().then(({data})=>{if(alive)setActorId(data.user?.id??"");});const {data:{subscription}}=client.auth.onAuthStateChange((_event,session)=>{if(alive)setActorId(session?.user.id??"");});return()=>{alive=false;subscription.unsubscribe();};},[]);
  useEffect(()=>{setStartInput(sessionStorage.getItem('opc-new-task-input')??'');},[]);
  useEffect(()=>{const account=new URL(location.href).searchParams.get('account');if(account&&/^[0-9a-f-]{36}$/i.test(account)){setSourceAccount(account);setIntent('topics');setShowSource(true);}},[]);
  useEffect(()=>{const value=sessionStorage.getItem('opc-work-return')??'';setWorkReturn(/^\/app\/(runtime\?session=[0-9a-f-]{36}|positioning\/[0-9a-f-]{36}(\/topics)?)([&#?].*)?$/i.test(value)?value:'');},[]);
  useEffect(()=>{setPendingStart(null);if(!actorId)return;const legacy=sessionStorage.getItem(startOperationKey);if(legacy){sessionStorage.setItem(startOperationKey+":legacy:"+Date.now(),legacy);sessionStorage.removeItem(startOperationKey);}const key=startOperationKey+":"+actorId,raw=sessionStorage.getItem(key);if(!raw)return;try{const op:StartOperation=JSON.parse(raw);if(op.actorId===actorId)setPendingStart(op);}catch{sessionStorage.removeItem(key);}},[actorId]);
  useEffect(()=>{if(!methodDialog)return;const onKey=(event:KeyboardEvent)=>{if(event.key==='Escape'){setMethodDialog(false);}};window.addEventListener('keydown',onKey);return()=>window.removeEventListener('keydown',onKey);},[methodDialog]);
  async function runStart(op:StartOperation){
    if(!actorId||op.actorId!==actorId){setError("登录账号已变化，请切回原账号恢复该请求。");return;}
    if(startLock.current)return;startLock.current=true;
    const key=startOperationKey+":"+actorId;
    setError("");sessionStorage.setItem(key,JSON.stringify(op));setPendingStart(op);
    try {
      const {actorId:_,...request}=op;void _;const d=await start.mutateAsync(request);
      sessionStorage.removeItem(key);setPendingStart(null);grantOpeningIntent(sessionStorage,d.draftId);location.href="/app/positioning/"+d.draftId;
    } catch (cause) {
      const code = cause instanceof Error ? cause.message : '';
      if (code.includes('OPC_PROFILE_LIMIT')) {
        sessionStorage.removeItem(key);
        setPendingStart(null);
        setError(PROFILE_ARCHIVE_TEXT.limitReached);
      } else {
        setError("未能建立定位草稿。完整的原开始请求已保留，请恢复该请求。");
      }
    } finally {startLock.current=false;}
  }
  async function begin(mode:StartMode) {
    // POSITIONING-FIX (Owner 2026-12-07): the start screen shows at once (正在建立定位草稿…, or why it cannot start), never the chat page.
    setDirectEntry(mode);
    if(pendingStart){setError("请先恢复上次开始请求；恢复完成后再选择其他业务。");return;}
    const registration = catalog.data?.[0]?.id;
    if (!registration) return;
    if(!actorId)return;
    await runStart({actorId,requestId:crypto.randomUUID(),registration,mode,businessId:null});
  }
  useEffect(()=>{
    if(!actorId||!catalog.data?.length)return;
    const entry=readStartEntry(location.search),intentId=entry?.intent;
    if(!entry||!intentId||autoIntent.current===actorId+intentId)return;
    autoIntent.current=actorId+intentId;
    const raw=sessionStorage.getItem(startOperationKey+':'+actorId);
    if(raw){try{const op:StartOperation=JSON.parse(raw);if(op.actorId===actorId){
      // A retained start of the other kind is never resumed as this one: the user recovers it explicitly first.
      if(!retainedMatches(op.mode,entry.mode)){setError(START_TEXT[entry.mode].otherPending);return;}
      void runStart(op);return;}}catch{/* retained error is shown by hydration */}return;}
    void runStart({actorId,requestId:intentId,registration:catalog.data[0]!.id,mode:entry.mode,businessId:null});
  },[actorId,catalog.data]);
  const accounts:StartAccount[]=(library.data?.businesses??[]).flatMap((business:{name:string;accounts:Array<Omit<StartAccount,'businessName'>>})=>business.accounts.map(account=>({...account,businessName:business.name})));
  const topicAccounts=accounts.flatMap(account=>{
    const strategy=(list.data?.drafts??[]).find((draft:{draftId:string;state:string;currentVersion?:number})=>draft.draftId===account.strategyDraftId);
    // A revision opens a new draft round without deleting its previously
    // confirmed version. Keep the owned topic entry reachable; the topic page
    // and server still decide whether an existing binding can continue or a
    // new one may be created from the current published round.
    return strategy&&(strategy.state==='published'||(strategy.currentVersion??0)>0)?[{...account,strategyState:strategy.state}]:[];
  });
  // Known only once both reads answered: no account has a confirmed positioning. Unknown (loading, failed) is not "none".
  const profiles = useProfileBusinesses();
  const unlinked = independentDrafts(list.data?.drafts, profiles.businesses, accounts.map(a=>a.strategyDraftId));
  const noPositioning=!!profiles.businesses&&!unlinked.length&&library.isSuccess&&list.isSuccess&&!library.error&&!list.error&&!topicAccounts.length;
  const toolsOpen=publishTools.data?.ownData===true;
  function chooseTopics(){setIntent('topics');setShowSource(true);if(!startInput.trim()){const value='请基于当前账号定位，帮我策划下一批选题。';setStartInput(value);sessionStorage.setItem('opc-new-task-input',value);}}
  function choosePosition(){setMethodDialog(true);setIntent('position');setShowSource(false);if(!startInput.trim()){const value='我想梳理一个账号的定位，请从需要确认的问题开始。';setStartInput(value);sessionStorage.setItem('opc-new-task-input',value);}}
  // The profile allowance is used (OPC_PROFILE_LIMIT): the ways out, the same on the one-click start screen and on this page.
  // The list offers 继续已有的定位 and archiving; the link is the upgrade, on the signed-in membership page (not the public pricing page).
  const limitWaysOut=error===PROFILE_ARCHIVE_TEXT.limitReached&&<><ProfileArchiveList limitReached/>
    <Link href="/app/profile?tab=subscription">查看会员方案 →</Link></>;
  if(directEntry)return <WorkspaceFrame area="start"><main className={styles.page}><section className={styles.selection} aria-label="正在进入定位流程"><h1>{START_TEXT[directEntry].title}</h1>{start.isPending&&<p role="status">正在建立定位草稿…</p>}<QueryNotice error={catalog.error} loading={catalog.isPending} label="定位方法" retry={()=>catalog.refetch()}/>{catalog.isSuccess&&!catalog.data?.length&&<p>当前没有已发布的定位方法。</p>}{error&&<p role="alert">{error}</p>}{limitWaysOut}{error&&pendingStart&&<Button disabled={start.isPending} onClick={()=>void runStart(pendingStart)}>恢复上次开始请求</Button>}<Link href="/app/positioning" onClick={()=>setDirectEntry(null)}>返回对话入口</Link></section></main></WorkspaceFrame>;
  return (
    <WorkspaceFrame area="start"><main className={styles.page} style={{position:'relative'}} {...drop.props}><ImageDropHint show={drop.dragging}/>
      <header className={styles.startTop}><strong>我的增长工作</strong>{workReturn&&<Link href={workReturn}>返回当前工作 →</Link>}</header><div className={styles.content}>
      <header className={styles.hero}><h1>今天，想推进什么？</h1></header>
      <section className={styles.actions} aria-label="选择新任务">
        <button aria-pressed={intent==='topics'} onClick={chooseTopics}><Sparkles size={15}/>做一批新选题</button>
        <button aria-pressed={intent==='position'} onClick={choosePosition}><Target size={15}/>梳理账号定位</button>
        {toolsOpen?<><Link prefetch={false} href="/app/publish-monitor"><ChartNoAxesColumnIncreasing size={15}/>数据复盘</Link>
          <Link prefetch={false} href="/app/publish-schedule"><CalendarDays size={15}/>发布排期</Link></>
          :<><button disabled><ChartNoAxesColumnIncreasing size={15}/>数据复盘</button><button disabled><CalendarDays size={15}/>发布排期</button></>}
      </section>
      <CompareHost resolveSession={free.ensureSession} question={startInput}
        disabled={free.busy||!compareSkill.ready}
        blockedReason={free.references.length?'带 @ 引用资料的消息暂时不能多模型对比，请去掉引用后再试。'
          :images.images.length||images.busy?'附了图片的消息暂时不能多模型对比，请移除图片后再试。':undefined}
        skill={compareSkill.skill}
        onStarted={(_compareId,_names,session)=>{
          // The compare belongs to the new conversation now: carry the chosen Skill there and open it (the question stays in its history).
          try{sessionStorage.removeItem('opc-new-task-input');if(skillId)localStorage.setItem('opc-runtime-skill:'+session,skillId);}catch{}
          location.assign('/app/runtime?session='+session);}}/>
      <WorkComposer value={startInput} onChange={value=>{setStartInput(value);sessionStorage.setItem('opc-new-task-input',value);}} onSend={()=>void free.send(startInput,skillId,images.images)} disabled={free.busy} images={images} referenceList={free.references} onReferencesChange={free.setReferences} label="新任务内容" placeholder="问一个问题，或描述你想做的事…" skillId={skillId} onSkillChange={setSkillId} note="直接发送即可开始对话，也可以添加资料或选择技能。" tools={<ComparePhoneEntry/>}/>
      {free.error&&<p role="alert">{free.error}</p>}
      {/* UI-B: topic and positioning work cannot read referenced documents; the text carries over without them. */}
      {intent&&free.references.length>0&&<p role="note">
        选题、内容和账号定位流程不会读取 @ 引用的文档，带过去的只是文件名文字。要让 AI 读文档，请直接发送，开始一段对话。</p>}
      {showSource&&intent==='topics'&&(noPositioning
        ?<section className={styles.selection} aria-label="选择任务来源"><h2>先完成定位，再做选题</h2>
          <TopicsEmpty onStart={choosePosition}/></section>
        :<section className={styles.selection} aria-label="选择任务来源"><h2>选择账号的定位策略</h2><p>查看账号与来源后进入对应选题对话；此步不会自动采用选题或生成内容。</p>{topicAccounts.filter(a=>!sourceAccount||a.projectId===sourceAccount).map(a=><Link key={a.projectId} href={'/app/positioning/'+a.strategyDraftId+'/topics'} onClick={()=>{if(startInput.trim())localStorage.setItem('opc-topic-input:'+a.strategyDraftId,startInput);}}>{platformName(a.platform)} · {a.account}<small>{a.businessName}{a.strategyState==='published'?' · 定位已确认':' · 定位修订中；可继续已绑定工作'}</small></Link>)}
          {profiles.error && <p role="alert">暂时读不到定位档案，请稍后重试。</p>}
          {!sourceAccount && unlinked.map(d => <Link key={d.draftId} href={'/app/positioning/'+d.draftId+'/topics'}
            onClick={() => { if(startInput.trim())localStorage.setItem('opc-topic-input:'+d.draftId,startInput); }}>
            {d.name}<small>定位已确认 · 尚未关联账号</small></Link>)}</section>)}
      <section className={styles.discovery}><div className={styles.discoveryHead}><div className={styles.recommendTabs}>{([['all','为你推荐'],['strategy','策略'],['writing','写作'],['operations','运营']] as const).map(([id,label])=><button key={id} aria-pressed={recommendation===id} onClick={()=>setRecommendation(id)}>{label}</button>)}</div><Link href="/app/workbench/marketplace">浏览全部 →</Link></div><div className={styles.discoverGrid}>
        {(recommendation==='all'||recommendation==='strategy')&&<StrategyCards startHere={noPositioning} onTopics={chooseTopics} onPosition={choosePosition}/>}
        {(recommendation==='all'||recommendation==='writing')&&<><button onClick={()=>{setIntent('content');setShowSource(true);}}><span className={`${styles.moduleVisual} ${styles.artDraft}`}><span className={styles.big}>从一句，<br/>到一篇。</span><span className={styles.lines}><i/><i/><i/></span></span><strong>从选题写到成稿</strong><small>内容创作，把思路写清楚</small></button><Link href="/app/workbench/marketplace"><span className={`${styles.moduleVisual} ${styles.artRewrite}`}><span className={styles.wordPaper}><b>长文</b><small>ORIGINAL</small></span><span>→</span><span className={styles.wordPaper}><b>短句</b><small>RECRAFTED</small></span></span><strong>换个平台，继续表达</strong><small>跨平台改编，保留内容的核心</small></Link><Link href="/app/workbench/marketplace"><span className={`${styles.moduleVisual} ${styles.artTitle}`}><span className={styles.big}>值得<br/>被看见。</span><span className={styles.underline}/></span><strong>推敲一个好标题</strong><small>内容创作，标题讨论快捷起点</small></Link><Link href="/app/workbench/marketplace"><span className={`${styles.moduleVisual} ${styles.artOpening}`}><span className={styles.quote}>“</span><b>从一个真实<br/>的瞬间开始。</b></span><strong>让开头更具体</strong><small>内容创作，开头修改快捷起点</small></Link></>}
        {(recommendation==='all'||recommendation==='operations')&&<OperationsCards open={toolsOpen}/>}
      </div></section>
      {showSource&&intent==='content'&&<section className={styles.selection} aria-label="选择任务来源"><h2>选择已有内容工作</h2><p>只进入你选择的原工作；浏览列表不会生成或保存稿件。</p>{accounts.flatMap(a=>a.items.map(item=><Link key={item.workItemId} href={'/app/runtime?session='+item.sessionId}>{item.title}<small>{platformName(a.platform)} · {a.account}</small></Link>))}{library.isSuccess&&!library.error&&!accounts.some(a=>a.items.length)&&<p>当前没有已采用的内容工作。先在选题对话中明确采用一条选题。</p>}</section>}
      <QueryNotice error={catalog.error} loading={catalog.isPending} label="定位方法" retry={()=>catalog.refetch()}/>
      <QueryNotice error={library.error||list.error} loading={library.isPending||list.isPending} label="账号与资料" retry={()=>Promise.all([library.refetch(),list.refetch()])}/>
      {pendingStart&&!start.isPending&&<section className={styles.selection} aria-label="待恢复的开始请求"><p>上次开始定位的结果尚未确认。先恢复同一请求，避免把草稿绑定到另一个业务。</p><Button onClick={()=>runStart(pendingStart)}>恢复上次开始请求</Button></section>}
      {methodDialog&&<div className={styles.modalScrim} role="presentation"><section className={styles.methodDialog} role="dialog" aria-modal="true" aria-label="梳理账号定位"><header><h2>梳理账号定位</h2><button autoFocus aria-label="关闭窗口" onClick={()=>setMethodDialog(false)}><X size={17}/></button></header><p>开始新账号的定位分析；已经有定位的，选「我已有定位」，把它粘贴或描述给 AI 教练，再逐步核对确认。</p><div className={styles.methodActions}><button disabled={!actorId||!catalog.data?.length||start.isPending||Boolean(pendingStart)} onClick={()=>{setMethodDialog(false);void begin('mentor');}}>{START_TEXT.mentor.action}</button><button disabled={!actorId||!catalog.data?.length||start.isPending||Boolean(pendingStart)} onClick={()=>{setMethodDialog(false);void begin('manual');}}>{START_TEXT.manual.action}</button></div>
        <ProfileArchiveList/></section></div>}
      {error && <p role="alert">{error}</p>}
      {limitWaysOut}
    </div></main></WorkspaceFrame>
  );
}
