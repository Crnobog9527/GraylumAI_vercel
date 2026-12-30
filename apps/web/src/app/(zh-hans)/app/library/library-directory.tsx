/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, FileText, Folder, Search } from 'lucide-react';
import { trpc } from '@/trpc/client';
import { accountHasContent } from '@/lib/live-positioning';
import { platformName } from '@/components/publish-monitor/labels';
import { DirectoryView } from '@/components/workspace-v3/writing/directory-view';
import { DocumentDetailDialog } from '@/components/library/document-dialogs';
import { useLibraryDocuments } from '@/hooks/use-library-documents';
import { EvidenceList } from '@/components/research/evidence-list';
import { toEvidenceEntries } from '@/components/research/research-api';
import { describeRequest } from '@/components/research/research-model';
import type { VoiceState } from '@/lib/voice/format';
import type { Business } from './page';
import type { LibraryTab } from './library-tab';
import s from './library-directory.module.css';

type Account = Business['accounts'][number];
type Props = { businesses: Business[]; choose: (tab: LibraryTab) => void; report: (account: Account) => void; target?: string };
const categories = ['全部', '作品与稿件', '封面和视频', '我的文档', '定位报告', '我的文风', '搜索记录'] as const;
type Category = typeof categories[number];
type Row = {
  key: string; category: Category; title: string; date?: string | null; status: string; keywords?: string;
  platform?: string; direction?: string; preview?: ReactNode; open?: () => void;
};
type Cursor = { createdAt: string; operationId: string };

function Preview({ row, close }: { row: Row; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} onClose={close} className={s.preview}>
    <header><h2>{row.title}</h2><button onClick={close}>关闭</button></header>
    <small>{row.status}</small>{row.preview}
  </dialog>;
}

export function LibraryDirectory({ businesses, choose, report, target }: Props) {
  const [category, select] = useState<Category>('全部');
  const [query, search] = useState('');
  const [platform, scope] = useState('');
  const [direction, filter] = useState('');
  const [status, setStatus] = useState('');
  const [grid, setGrid] = useState(false);
  const [group, setGroup] = useState(true);
  const [oldest, sort] = useState(false);
  const [selected, show] = useState('');
  const [cursors, more] = useState<Cursor[]>([]);
  const docs = useLibraryDocuments();
  const voice = trpc.voice.state.useQuery(undefined, { retry: false });
  const pages = trpc.useQueries(t => [undefined, ...cursors].map(cursor =>
    t.research.evidence(cursor ? { limit: 20, cursor } : { limit: 20 })));
  const next = pages.at(-1)?.data?.nextCursor;
  // Only look up plan directions for the workspace business already present in this user's library.
  const current = target && new URL(target, 'https://local.invalid').searchParams.get('business');
  const businessId = businesses.find(b => b.businessId === current)?.businessId;
  const plan = trpc.growth.summary.useQuery({ businessId: businessId ?? '' }, { enabled: !!businessId, retry: false });
  const directions = new Map((businessId && plan.data?.businessId === businessId && !plan.error ? plan.data.slots : [])
    .map(slot => [slot.workItemId, slot.direction?.trim()]));
  const rows: Row[] = [];
  for (const business of businesses) for (const account of business.accounts.filter(accountHasContent)) {
    const name = account.displayName || account.account;
    if (account.strategyDraftId && account.sourceVersionId) rows.push({
      key: 'report-' + account.projectId, category: '定位报告', title: name + ' · 定位报告',
      platform: account.platform, status: account.sourceVersion ? '正式 v' + account.sourceVersion : '进行中',
      open: () => report(account),
    });
    for (const item of account.items) {
      if (item.deleted || item.archived) continue;
      const kind = item.contentType === 'video' ? 'script' : 'brief';
      const latest = item.content.filter(v => v.kind === kind).sort((a,b) => b.version - a.version)[0];
      const body = item.sourceAvailable && latest?.contentAvailable ? latest.body : null;
      const state = latest ? latest.status === 'final' ? '已定稿' : '草稿' : '待创作';
      rows.push({ key: 'work-' + account.projectId + '-' + item.workItemId, category: '作品与稿件',
        title: item.title, platform: account.platform, date: item.lastActivityAt ?? item.createdAt,
        direction: business.businessId === businessId ? directions.get(item.workItemId) : undefined,
        status: item.publication?.status === 'published' ? '已发布' : state,
        keywords: [name, account.account, item.brief, body].join(' '),
        preview: <><p>{platformName(account.platform)} · {name} · {latest ? '第 ' + latest.version + ' 版' : state}</p>
          <p>{body || item.brief || '暂无可预览的稿件'}</p></> });
    }
  }
  if (docs.ready) for (const doc of docs.documents) {
    if (doc.status === 'deleting') continue;
    rows.push({ key: 'doc-' + doc.id, category: '我的文档', title: doc.filename || '未命名文件', date: doc.created_at,
      status: doc.status === 'ready' ? '可用' : '暂不可用', open: doc.status === 'ready' ? undefined : () => choose('documents') });
  }
  const profile = voice.data as VoiceState | undefined;
  const version = profile?.confirmed ?? profile?.latest;
  if (!voice.error && version) rows.push({ key: 'voice', category: '我的文风', title: '我的文风 · 第 ' + version.version + ' 版',
    status: profile?.confirmed ? '已确认' : '未确认', date: version.createdAt,
    keywords: version.profile?.tone, open: () => choose('voice') });
  for (const entry of toEvidenceEntries(pages.flatMap(page => page.error ? [] : page.data?.items ?? []))) {
    const request = describeRequest(entry.tool, entry.args);
    rows.push({ key: 'search-' + entry.evidenceId, category: '搜索记录', title: request?.query || entry.conversationTitle,
      date: entry.fetchedAt, status: entry.state === 'succeeded' ? '已完成' : entry.state === 'failed' ? '失败' : '未确认',
      keywords: entry.conversationTitle,
      preview: <EvidenceList entries={[entry]}/> });
  }
  const term = query.trim().toLowerCase();
  const scoped = rows.filter(r => (!platform || r.platform === platform) && (!direction || r.direction === direction)
    && (!status || r.status === status) && (!term || [r.title, r.direction, r.keywords, r.platform && platformName(r.platform)]
      .some(value => value?.toLowerCase().includes(term))));
  const visible = scoped.filter(r => category === '全部' || category === r.category)
    .sort((a,b) => !a.date ? b.date ? 1 : 0 : !b.date ? -1 : a.date.localeCompare(b.date) * (oldest ? 1 : -1));
  const active = visible.find(r => r.key === selected);
  const document = docs.documents.find(doc => active?.key === 'doc-' + doc.id && doc.status === 'ready');
  const loading = docs.pending || voice.isPending || pages.some(p => p.isPending) || plan.isLoading;
  const failed = docs.error || voice.error || pages.some(p => p.error) || plan.error;
  const groups = group && category === '全部' ? categories.slice(1) : [category];
  return <section aria-label="全部资料" className={s.directory}>
    <header><label><Search size={16}/><input type="search" aria-label="搜索资料" placeholder="搜标题、稿件里的话、文件"
      value={query} onChange={e => search(e.target.value)}/></label>
      <select aria-label="资料管理" value="" onChange={event => choose(event.target.value as LibraryTab)}>
        <option disabled value="">资料管理</option>
        <option value="topics">选题与稿件</option>
        <option value="voice">我的文风</option>
        <option value="evidence">搜索记录</option>
      </select>
      <button onClick={() => choose('documents')}>{docs.uploadEnabled ? '上传与管理文档' : '管理文档'}</button>
    </header>
    <nav aria-label="资料平台">{['', ...new Set(rows.flatMap(r => r.platform ? [r.platform] : []))].map(p =>
      <button key={p} aria-pressed={platform === p} onClick={() => scope(p)}>{p ? platformName(p) : '全部平台'}
        <small> {p ? rows.filter(r => r.platform === p).length : rows.length}</small></button>)}</nav>
    <nav aria-label="资料库分类">{categories.map(c => <button key={c} aria-pressed={category === c} onClick={() => select(c)}>
      {c} <small>{scoped.filter(r => c === '全部' || c === r.category).length}</small></button>)}</nav>
    <div className={s.tools}>
      <select aria-label="内容方向" value={direction} onChange={e => filter(e.target.value)}>
        <option value="">全部内容方向</option>
        {[...new Set(rows.map(r => r.direction).filter(Boolean))].map(d => <option key={d}>{d}</option>)}
      </select>
      <select aria-label="资料状态" value={status} onChange={e => setStatus(e.target.value)}>
        <option value="">全部状态</option>{[...new Set(rows.map(r => r.status))].map(v => <option key={v}>{v}</option>)}
      </select>
      <select aria-label="分组" value={group ? 'category' : 'none'} onChange={e => setGroup(e.target.value === 'category')}>
        <option value="category">按分类</option><option value="none">不分组</option>
      </select>
      <select aria-label="排序" value={oldest ? 'old' : 'new'} onChange={e => sort(e.target.value === 'old')}>
        <option value="new">最近在前</option><option value="old">最早在前</option>
      </select>
      {(query || direction || status || platform || category !== '全部') && <button onClick={() => {
        search(''); filter(''); setStatus(''); scope(''); select('全部');
      }}>清除筛选</button>}
      <span aria-live="polite">{visible.length} 项</span><DirectoryView grid={grid} change={setGrid}/>
    </div>
    {loading && <p role="status">正在读取资料…</p>}
    {!!failed && <p role="alert">部分资料或方向未能读取，当前仅显示已读取的结果。
      <button onClick={() => {
        if (docs.error) void docs.reload();
        if (voice.error) void voice.refetch();
        if (plan.error) void plan.refetch();
        pages.forEach(p => { if (p.error) void p.refetch(); });
      }}>重试</button></p>}
    {category === '封面和视频' ? <p>暂无可展示的封面和视频。视频稿在「作品与稿件」中。</p> :
      !loading && !failed && !visible.length && <p>已读取的资料中没有匹配项。</p>}
    {groups.map(c => {
      const items = visible.filter(r => c === '全部' || r.category === c);
      return !!items.length && <details key={c} open>
        <summary><ChevronDown size={14}/>{c} · {items.length}</summary>
        <div className={grid ? s.grid : s.list}>{items.map(row =>
          <button key={row.key} className={s.row} onClick={() => row.open ? row.open() : show(row.key)}>
            {row.category === '作品与稿件' ? <FileText size={18}/> : <Folder size={18}/>}
            <strong>{row.title}<small>{row.direction}</small></strong>
            <span>{row.status}</span><span>{row.platform && platformName(row.platform)}</span>
            <time>{row.date?.slice(0,10)}</time>
          </button>)}</div>
      </details>;
    })}
    {docs.hasMore && (category === '全部' || category === '我的文档') &&
      <button disabled={docs.moreState.loading} onClick={() => void docs.loadMore()}>加载更多文档</button>}
    {docs.moreState.error && <p role="alert">{docs.moreState.error}</p>}
    {next && (category === '全部' || category === '搜索记录') &&
      <button onClick={() => more([...cursors, next])}>加载更多搜索记录</button>}
    {document ? <DocumentDetailDialog doc={document} onClose={() => show('')}/> :
      active?.preview && <Preview row={active} close={() => show('')}/>}
  </section>;
}
