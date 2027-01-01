/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, FileText, Folder, Search } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { readSessionUserIdSync } from '@/lib/session-user';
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
type Props = { worksPending: boolean; worksFailed: boolean;
  businesses: Business[]; choose: (tab: LibraryTab) => void; report: (account: Account) => void; target?: string };
const categories = ['全部', '作品与稿件', '封面和视频', '我的文档', '定位报告', '我的文风', '搜索记录'] as const;
type Category = typeof categories[number];
type Row = {
  key: string; category: Category; title: string; date?: string | null; status: string; keywords?: string;
  platforms?: string[]; account?: string; form?: string; direction?: string; preview?: ReactNode; open?: () => void;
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

export function LibraryDirectory(props: Props) {
  const current = props.target && new URL(props.target, 'https://local.invalid').searchParams.get('business');
  const actor = readSessionUserIdSync();
  const scope = actor && current && props.businesses.some(b => b.businessId === current) ? actor + '/' + current : '';
  return <Directory key={scope} {...props} owner={scope} />;
}

function Directory({ businesses, choose, report, target, worksPending, worksFailed, owner }: Props & { owner: string }) {
  const [category, select] = useState<Category>('全部');

  const [direction, filter] = useState('');
  const [status, setStatus] = useState('');
  const [grid, setGrid] = useState(false);
  const [group, setGroup] = useState('category');
  const [form, setForm] = useState('');
  const [date, setDate] = useState('');
  const [order, sort] = useState('new');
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
  // Keep search terms in this signed-in tab only, outside the persisted query allowlist.
  const client = useQueryClient();
  const [last] = useState(() => owner ? client.getQueryData<{ query: string; platform: string }>(['libraryFilters', owner]) : undefined);
  const [query, search] = useState(last?.query ?? '');
  const [platform, scope] = useState(last?.platform ?? '');
  useEffect(() => {
    if (owner) client.setQueryData(['libraryFilters', owner], { query, platform });
  }, [client, owner, query, platform]);
  const plan = trpc.growth.summary.useQuery({ businessId: businessId ?? '' }, { enabled: !!businessId, retry: false });
  const facts = businessId && !plan.error && plan.data?.businessId === businessId ? plan.data : undefined;
  const slots = facts?.slots ?? [];
  const directions = new Map(slots.map(slot => [slot.workItemId, slot.direction?.trim()]));
  const targets = new Map<string, Set<string>>();
  for (const work of [...slots, ...facts?.independentWorks ?? []]) {
    if (!work.workItemId) continue;
    const platforms = targets.get(work.workItemId) ?? new Set<string>();
    work.platforms?.forEach(p => platforms.add(p));
    targets.set(work.workItemId, platforms);
  }
  const rows: Row[] = [];
  for (const business of businesses.filter(b => !current || b.businessId === current)) for (const account of business.accounts.filter(accountHasContent)) {
    const name = account.displayName || account.account;
    if (account.strategyDraftId && account.sourceVersionId) rows.push({
      key: 'report-' + account.projectId, category: '定位报告', title: name + ' · 定位报告',
      platforms: [account.platform], status: account.sourceVersion ? '正式 v' + account.sourceVersion : '进行中',
      open: () => report(account),
    });
    for (const item of account.items) {
      if (item.deleted || item.archived) continue;
      const kind = item.contentType === 'video' ? 'script' : 'brief';
      const latest = item.content.filter(v => v.kind === kind).sort((a,b) => b.version - a.version)[0];
      const body = latest?.contentAvailable ? latest.body : null;
      const state = latest ? latest.status === 'final' ? '已定稿' : '草稿' : '待创作';
      const planned = targets.get(item.workItemId);
      // A publication can outlive the stage whose plan supplied its target platforms.
      const records = facts?.publications?.filter(p => p.workItemId === item.workItemId && p.state === 'published') ?? [];
      const platforms = [...new Set([...(planned?.size ? planned : [account.platform]), ...records.map(p => p.platform)])];
      const sent = records.filter(p => !platform || p.platform === platform);
      const published = sent.some(p => !p.simulated) || (item.publication?.status === 'published'
        && (!platform || platform === account.platform));
      const simulated = sent.some(p => p.simulated);
      const form = ({article:'文章',image_text:'图文',video:'视频稿'} as Record<string,string>)[item.contentType ?? ''];
      rows.push({ key: 'work-' + account.projectId + '-' + item.workItemId, category: '作品与稿件',
        title: item.title, platforms, account: name, form, date: item.lastActivityAt ?? item.createdAt,
        direction: business.businessId === businessId ? directions.get(item.workItemId) : undefined,
        status: published ? '已发布' : simulated ? '模拟成功' : state,
        keywords: [name, account.account, item.brief, body].join(' '),
        preview: <><p>{platforms.map(p => platformName(p)).join(" · ")} · {name} · {latest ? '第 ' + latest.version + ' 版' : state}</p>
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
  const voiceStatus = { generating:'学习中', draft:'待确认', confirmed:'已确认', superseded:'已替换', stale:'已过期', failed:'学习失败' };
  if (!voice.error && version) rows.push({ key: 'voice', category: '我的文风', title: '我的文风 · 第 ' + version.version + ' 版',
    status: voiceStatus[version.status], date: version.createdAt,
    keywords: version.profile?.tone, open: () => choose('voice') });
  for (const entry of toEvidenceEntries(pages.flatMap(page => page.error ? [] : page.data?.items ?? []))) {
    const request = describeRequest(entry.tool, entry.args);
    rows.push({ key: 'search-' + entry.evidenceId, category: '搜索记录', title: request?.query || entry.conversationTitle,
      date: entry.fetchedAt, status: entry.state === 'succeeded' ? '已完成' : entry.state === 'failed' ? '失败' : '未确认',
      keywords: entry.conversationTitle,
      preview: <EvidenceList entries={[entry]}/> });
  }
  const term = query.trim().toLowerCase();
  const day = (r: Row) => r.date ? new Date(r.date).toLocaleDateString('sv-SE') : '';
  const scoped = rows.filter(r => (!platform || r.platforms?.includes(platform)) && (!direction || r.direction === direction)
    && (!form || form === r.form) && (!date || day(r) === date)
    && (!status || r.status === status) && (!term || [r.title, r.direction, r.keywords, ...r.platforms?.map(p => platformName(p)) ?? []]
      .some(value => value?.toLowerCase().includes(term))));
  const visible = scoped.filter(r => category === '全部' || category === r.category)
    .sort((a,b) => {
      if (order === 'name') return a.title.localeCompare(b.title, 'zh');
      if (!a.date || !b.date) return Number(!!b.date) - Number(!!a.date);
      return (Date.parse(a.date) - Date.parse(b.date)) * (order === 'old' ? 1 : -1);
    });
  const active = visible.find(r => r.key === selected);
  const document = docs.documents.find(doc => active?.key === 'doc-' + doc.id && doc.status === 'ready');
  const unknown = (c: Category) => (worksPending || worksFailed) && ['全部','作品与稿件','定位报告'].includes(c);
  const loading = docs.pending || voice.isPending || pages.some(p => p.isPending) || plan.isLoading;
  const failed = docs.error || voice.error || pages.some(p => p.error) || plan.error;
  const groups = new Map<string, Row[]>();
  for (const row of visible) {
    const labels = group === 'platform' ? row.platforms?.map(p => platformName(p)) ?? ['各平台共用']
      : [group === 'direction' ? row.direction || '未分方向' : group === 'date' ? day(row) || '日期未知'
        : group === 'category' ? row.category : category];
    for (const label of labels) {
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label)!.push(row);
    }
  }
  const sections = group === 'category' ? categories.flatMap(c => groups.has(c) ? [[c,groups.get(c)!] as const] : []) : [...groups];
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
    <nav aria-label="资料平台">{['', ...new Set(rows.flatMap(r => r.platforms ?? []))].map(p =>
      <button key={p} aria-pressed={platform === p} onClick={() => scope(p)}>{p ? platformName(p) : '全部平台'}
        <small> {unknown('全部') ? '—' : p ? rows.filter(r => r.platforms?.includes(p)).length : rows.length}</small></button>)}</nav>
    <nav aria-label="资料库分类">{categories.map(c => <button key={c} aria-pressed={category === c} onClick={() => select(c)}>
      {c} <small>{unknown(c) ? '—' : scoped.filter(r => c === '全部' || c === r.category).length}</small></button>)}</nav>
    <div className={s.tools}>
      <select aria-label="内容方向" value={direction} onChange={e => filter(e.target.value)}>
        <option value="">全部内容方向</option>
        {[...new Set(rows.map(r => r.direction).filter(Boolean))].map(d => <option key={d}>{d}</option>)}
      </select>
      <select aria-label="资料状态" value={status} onChange={e => setStatus(e.target.value)}>
        <option value="">全部状态</option>{[...new Set(rows.map(r => r.status))].map(v => <option key={v}>{v}</option>)}
      </select>
      <select aria-label="作品形式" value={form} onChange={e => setForm(e.target.value)}>
        <option value="">全部形式</option>{[...new Set(rows.map(r => r.form).filter(Boolean))].map(f => <option key={f}>{f}</option>)}
      </select>
      <select aria-label="资料日期" value={date} onChange={e => setDate(e.target.value)}>
        <option value="">全部日期</option>{[...new Set(rows.map(day).filter(Boolean))].sort().reverse().map(d => <option key={d}>{d}</option>)}
      </select>
      <select aria-label="分组" value={group} onChange={e => setGroup(e.target.value)}>
        <option value="platform">按平台</option><option value="direction">按方向</option><option value="date">按日期</option>
        <option value="category">按分类</option><option value="none">不分组</option>
      </select>
      <select aria-label="排序" value={order} onChange={e => sort(e.target.value)}>
        <option value="new">最近在前</option><option value="old">最早在前</option><option value="name">按名字</option>
      </select>
      {(query || date || form || direction || status || platform || category !== '全部') && <button onClick={() => {
        search(''); filter(''); setDate(''); setForm(''); setStatus(''); scope(''); select('全部');
      }}>清除筛选</button>}
      <span aria-live="polite">{unknown(category) ? '—' : visible.length} 项</span><DirectoryView grid={grid} change={setGrid}/>
    </div>
    {platform && <p>另有 {rows.filter(r => !r.platforms).length} 份各平台共用的资料。<button onClick={() => scope('')}>显示全部平台</button></p>}
    {(docs.hasMore || next) && <p>数量与搜索仅含已加载的资料，可在下方继续加载文档或搜索记录。</p>}
    {loading && <p role="status">正在读取资料…</p>}
    {!!failed && <p role="alert">部分资料或方向未能读取，当前仅显示已读取的结果。
      <button onClick={() => {
        if (docs.error) void docs.reload();
        if (voice.error) void voice.refetch();
        if (plan.error) void plan.refetch();
        pages.forEach(p => { if (p.error) void p.refetch(); });
      }}>重试</button></p>}
    {category === '封面和视频' ? <p>暂无可展示的封面和视频。视频稿在「作品与稿件」中。</p> :
      !unknown(category) && !loading && !failed && !visible.length && <p>已读取的资料中没有匹配项。</p>}
    {sections.map(([c,items]) => {
      return !!items.length && <details key={c} open>
        <summary><ChevronDown size={14}/>{c} · {items.length}</summary>
        <div className={grid ? s.grid : s.list}>{items.map(row =>
          <button key={row.key} className={s.row} onClick={() => row.open ? row.open() : show(row.key)}>
            {row.category === '作品与稿件' ? <FileText size={18}/> : <Folder size={18}/>}
            <strong>{row.title}<small>{[row.account, row.direction, row.form].filter(Boolean).join(' · ')}</small></strong>
            <span>{row.status}</span><span>{row.platforms?.map(p => platformName(p)).join(' · ')}</span>
            <time>{day(row)}</time>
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
