/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

const state = vi.hoisted(() => ({
  search: '',
  connections: {} as Record<string, unknown>, data: {} as Record<string, unknown>, library: {} as Record<string, unknown>,
  reviews: {} as Record<string, unknown>, features: {} as Record<string, unknown>, reviewAsked: [] as boolean[],
}));
const mutation = vi.hoisted(() => () => ({ mutate: () => {}, mutateAsync: async () => ({}), isPending: false, error: null,
  data: undefined }));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(state.search) }));
vi.mock('@/trpc/client', () => ({ trpc: {
  settings: { getMembershipPlans: { useQuery: () => ({ data: [] }) } },
  useUtils: () => ({ publishMonitor: { connections: { invalidate: vi.fn() }, data: { invalidate: vi.fn() }, trend: { invalidate: vi.fn(), prefetch: vi.fn() },
    settings: { invalidate: vi.fn() }, review: { export: { fetch: vi.fn() }, pillars: { invalidate: vi.fn() } } } }),
  opc: { library: { useQuery: () => state.library } },
  publishMonitor: {
    connections: { useQuery: () => state.connections }, data: { useQuery: () => state.data },
    trend: { useQuery: () => ({ isPending: true }) },
    postHistory: { useQuery: () => ({ isPending: true }) },
    refresh: { useMutation: mutation }, disconnect: { useMutation: mutation }, linkPost: { useMutation: mutation },
    addBenchmark: { useMutation: mutation }, connectTikhub: { useMutation: mutation }, manualImport: { useMutation: mutation },
    settings: { useQuery: () => ({ data: { autoReviewEnabled: true, autoReviewEnabledAt: '2026-10-20T00:00:00Z' } }) },
    setAutoReview: { useMutation: mutation },
    features: { useQuery: () => state.features },
    review: { list: { useQuery: (_: unknown, o?: { enabled?: boolean }) => { state.reviewAsked.push(o?.enabled !== false); return state.reviews; } },
      pillars: { useQuery: () => ({ isPending: false, error: null, data: [] }) },
      savePillars: { useMutation: () => ({ mutate: () => {}, isPending: false }) } },
  },
} }));
import { DataReviewView, tabFromSearch } from './DataReviewView';
import { PostsPanel, type Post } from './PostsPanel';
import { ReviewPanel } from './ReviewPanel';
import { ConnectionsPanel, blockingProjectIds, stateTone, type Connection } from './ConnectionsPanel';

const ok = (data: unknown) => ({ isPending: false, isSuccess: true, data, error: null });
const failed = (message: string) => ({ isPending: false, isSuccess: false, data: undefined, error: { message, data: {} } });
const text = (html: string) => html.replace(/<[^>]*>/g, '');
const post = (over: Partial<Post> = {}): Post => ({ id: 'p1', connectionId: 'c1', source: 'postforme', url: 'https://x.com/a/status/1',
  postedAt: '2026-10-20T08:00:00Z', postedAtSource: 'x_snowflake', firstSeenAt: '2026-10-21T00:00:00Z', titleExcerpt: '合成作品',
  workItemId: null, latest: { capturedOn: '2026-10-22', metrics: { likes: 0, views: 30 }, missingFields: ['shares'] }, ...over });

beforeEach(() => {
  state.search = '';
  state.connections = ok([]);
  state.data = ok({ windowDays: 30, connections: [], posts: [] });
  state.library = ok({ businesses: [] });
  state.reviews = ok([]);
  state.features = ok({ ownData: true, weeklyReview: true, publish: false });
  state.reviewAsked = [];
});

describe('data review page access follows the server', () => {
  it('says the feature is not open while the admin switch is off, without offering anything to do', () => {
    state.connections = failed('PUBLISH_MONITOR_DISABLED');
    state.data = failed('PUBLISH_MONITOR_DISABLED');
    const html = renderToStaticMarkup(<DataReviewView />);
    expect(text(html)).toContain('作品数据和复盘还没有开放。');
    expect(text(html)).not.toContain('重试');
    expect(text(html)).not.toContain('连接账号');
  });
  it('shows the upgrade note to a free account (the server refused the data window)', () => {
    state.data = failed('PUBLISH_MONITOR_ENTITLEMENT_REQUIRED');
    const html = renderToStaticMarkup(<DataReviewView />);
    expect(text(html)).toContain('开通会员，看你的账号数据');
    expect(text(html)).toContain('示例');
    expect(text(html)).toContain('看会员方案');
    expect(text(html)).not.toContain('$29');
    expect(text(html)).not.toContain('作品数据（近');
  });
  it('a saved copy never outlives a refusal: once the re-read is refused, the upgrade note replaces the shown data', () => {
    // The page's reads are kept in this browser (lib/persisted-cache.ts) and shown at once; when the membership has ended,
    // the re-read behind them fails while the saved data is still in the query. The refusal wins.
    const saved = { windowDays: 90, connections: [{ id: 'c1', platform: 'x' }], posts: [post()] };
    state.data = { ...failed('PUBLISH_MONITOR_ENTITLEMENT_REQUIRED'), data: saved };
    state.connections = { ...failed('PUBLISH_MONITOR_ENTITLEMENT_REQUIRED'), data: [] };
    const html = renderToStaticMarkup(<DataReviewView />);
    expect(text(html)).toContain('开通会员，看你的账号数据');
    expect(text(html)).not.toContain('合成作品');
    expect(text(html)).not.toContain('近 90 天数据');
  });
  it('a member opens on the trend dashboard; the posts tab is still there', () => {
    state.data = ok({ windowDays: 30, connections: [{ id: 'c1', platform: 'x' }], posts: [post()] });
    const html = renderToStaticMarkup(<DataReviewView />);
    expect(html).toContain('id="pm-trend"');
    expect(text(html)).toContain('作品数据');
    expect(text(html)).not.toContain('作品数据（近');
  });
  it('while the first read runs, draws the tab bar inert and a wordless skeleton (no jump when the data arrives)', () => {
    state.data = { isPending: true };
    const html = renderToStaticMarkup(<DataReviewView />);
    expect(html).toContain('data-testid="trend-skeleton"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain('role="tab"');
    expect(text(html)).not.toMatch(/读取中|加载/);
  });
  // Walkthrough 2026-11-11, item 30: a visitor without the plan saw the five tab names for a few seconds, then the upgrade notice.
  it('while the first read runs, the five tab names are placeholders (sized by the text, not painted) and none is marked current', () => {
    state.data = { isPending: true };
    const html = renderToStaticMarkup(<DataReviewView />);
    expect(html.match(/data-tab-placeholder/g)).toHaveLength(5);
    expect(html).not.toContain('data-state="active"');
    const css = readFileSync(fileURLToPath(new URL('./data-review.module.css', import.meta.url)), 'utf8');
    expect(css).toMatch(/\.skTab \{[^}]*color: transparent;/);
  });
  it('a read failure is announced and offers a retry', () => {
    state.data = failed('PUBLISH_MONITOR_UNAVAILABLE');
    const html = renderToStaticMarkup(<DataReviewView />);
    expect(html).toContain('role="alert"');
    expect(text(html)).toContain('暂时读不到，请稍后重试。');
    expect(text(html)).toContain('重试');
  });
  it('a member sees the five tabs and the size of the data window', () => {
    state.data = ok({ windowDays: 90, connections: [], posts: [] });
    const html = renderToStaticMarkup(<DataReviewView />);
    expect(html.match(/role="tab"/g)).toHaveLength(5);
    expect(text(html)).toContain('近 90 天数据');
  });
  it('opens the tab named in the address, and the trend tab for anything else', () => {
    expect(tabFromSearch('?tab=accounts')).toBe('accounts');
    expect(tabFromSearch('?returnTo=%2Fapp&tab=import')).toBe('import');
    expect(tabFromSearch('?tab=admin')).toBe('trend');
    expect(tabFromSearch('')).toBe('trend');
    expect(tabFromSearch('tab=accounts')).toBe('accounts');
  });
  // Validation of #1882: from one-click publishing's "去连接账号" the address became ?tab=accounts but the page stayed on 数据趋势
  // until a reload. The tab comes from the router's search params; there is no `window` in this test, as there is no new
  // `window.location` yet when a page is drawn during an in-app navigation.
  it('takes the tab from the router\'s search params, not from window.location', () => {
    state.data = ok({ windowDays: 30, connections: [], posts: [] });
    const active = (html: string) => html.match(/<button[^>]*role="tab"[^>]*data-state="active"[^>]*>([^<]*)</)?.[1]
      ?? html.match(/<button[^>]*data-state="active"[^>]*role="tab"[^>]*>([^<]*)</)?.[1];
    expect(typeof window).toBe('undefined');
    expect(active(renderToStaticMarkup(<DataReviewView />))).toBe('数据趋势');
    state.search = 'tab=accounts';
    expect(active(renderToStaticMarkup(<DataReviewView />))).toBe('账号');
    state.search = 'returnTo=%2Fapp&tab=import';
    expect(active(renderToStaticMarkup(<DataReviewView />))).toBe('表格导入');
    const source = readFileSync(fileURLToPath(new URL('./DataReviewView.tsx', import.meta.url)), 'utf8');
    expect(source).not.toContain('window.location.search');
  });
});

describe('posts', () => {
  it('shows a real 0, the platform gap and a missing date without inventing numbers', () => {
    const html = renderToStaticMarkup(<PostsPanel windowDays={90} posts={[post(), post({ id: 'p2', postedAt: null, postedAtSource: null,
      latest: null, titleExcerpt: null })]} connections={[{ id: 'c1', platform: 'x' }]} accountOf={() => undefined} onLinked={() => {}} />);
    const t = text(html);
    expect(t).toContain('作品数据（近 90 天）');
    expect(t).toContain('2026-10-20（按作品编号推算）');
    expect(t).toContain('平台不提供');
    expect(t).toContain('未提供');
    expect(t).toContain('未取到');
    expect(t).toContain('从连接那天开始记录');
  });
});

describe('posts on one list for every width', () => {
  it('names every number by its own label (the phone card and a screen reader have no header row), and marks a gap as a gap', () => {
    const html = renderToStaticMarkup(<PostsPanel windowDays={30} posts={[post()]} connections={[{ id: 'c1', platform: 'x' }]}
      accountOf={() => undefined} onLinked={() => {}} />);
    expect(html).toContain('<dt>播放/浏览</dt><dd data-missing="false">30</dd>');
    expect(html).toContain('<dt>分享</dt><dd data-missing="true">平台不提供</dd>');
    // A real 0 is a number, not a gap.
    expect(html).toContain('<dt>点赞</dt><dd data-missing="false">0</dd>');
    expect(html).not.toContain('<table');
  });
  it('with no post in the window says so and offers the two ways on', () => {
    const t = text(renderToStaticMarkup(<PostsPanel windowDays={30} posts={[]} connections={[]} accountOf={() => undefined}
      onLinked={() => {}} onOpenTab={() => {}} />));
    expect(t).toContain('这个时间范围里还没有读到作品');
    expect(t).toContain('看账号状态');
    expect(t).toContain('用表格导入');
  });
});

describe('accounts', () => {
  const own = (over: Partial<Connection>): Connection => ({ id: 'c1', businessId: 'b', accountProjectId: 'p', role: 'own',
    source: 'postforme', platform: 'x', displayHint: null, status: 'connected', consentRead: true, consentAutoTrack: true,
    consentPublish: false, lastSuccessAt: '2026-10-22T00:00:00Z', postCount: 3, ...over });
  const render = (connections: Connection[], gold = false) => text(renderToStaticMarkup(
    <ConnectionsPanel brands={[]} connections={connections} refresh={new Map([['c2', { id: 'c2', refreshError: 'x', delayed: false,
      manualRefreshAt: null, refreshState: null }]])} gold={gold} onChanged={() => {}} />));
  it('names each state instead of claiming there was no content', () => {
    const t = render([own({}), own({ id: 'c2' }), own({ id: 'c3', status: 'reauth_required' }), own({ id: 'c4', postCount: 0 })]);
    expect(t).toContain('数据更新失败');
    expect(t).toContain('需要重新授权');
    expect(t).toContain('重新授权');
    expect(t).toContain('还没读到作品，如果你已经发过，请重新授权');
    expect(t).not.toContain('本周没有发内容');
  });
  it('calls a never-read new connection "首次更新中", and a stale one "数据更新延迟"', () => {
    const delayed = (id: string) => new Map([[id, { id, refreshError: null, delayed: true, manualRefreshAt: null, refreshState: null }]]);
    const show = (c: Connection) => text(renderToStaticMarkup(<ConnectionsPanel brands={[]} connections={[c]}
      refresh={delayed(c.id)} gold={false} onChanged={() => {}} />));
    const fresh = show(own({ lastSuccessAt: null, postCount: 0 }));
    expect(fresh).toContain('首次更新中');
    expect(fresh).not.toContain('数据更新延迟');
    expect(show(own({}))).toContain('数据更新延迟');
  });
  it('lets a manual-only or re-authorizing account be connected, and blocks only a live real connection', () => {
    const ids = blockingProjectIds([own({ accountProjectId: 'live' }), own({ id: 'm', accountProjectId: 'manual', source: 'manual' }),
      own({ id: 'r', accountProjectId: 'reauth', status: 'reauth_required' }), own({ id: 'q', accountProjectId: 'quar', status: 'quarantined' }),
      own({ id: 't', accountProjectId: 'tik', source: 'tikhub', platform: 'douyin' }), own({ id: 'n', accountProjectId: null })]);
    expect([...ids].sort()).toEqual(['live', 'tik']);
  });
  it('offers re-authorization through the connect form, not a direct call without the platform details', () => {
    const t = render([own({ id: 'i', platform: 'instagram', status: 'reauth_required' })]);
    expect(t).toContain('重新授权');
  });
  it('offers publishing consent on a live Post for Me connection that has none, through the connect form', () => {
    expect(render([own({ platform: 'instagram' })])).toContain('允许一键发布');
    expect(render([own({ platform: 'bluesky', consentPublish: true })])).not.toContain('允许一键发布');
    expect(render([own({ source: 'tikhub', platform: 'douyin' })])).not.toContain('允许一键发布');
    expect(render([own({ status: 'reauth_required' })])).not.toContain('允许一键发布');
  });
  it('colours the state line by what the user has to do: act, keep an eye on it, or nothing', () => {
    const none = undefined;
    const delayed = { id: 'c1', refreshError: null, delayed: true, manualRefreshAt: null, refreshState: null };
    expect(stateTone(own({}), none)).toBe('ok');
    expect(stateTone(own({}), delayed)).toBe('warning');
    expect(stateTone(own({ postCount: 0 }), none)).toBe('warning');
    expect(stateTone(own({}), { ...delayed, delayed: false, refreshError: 'x' })).toBe('error');
    // A stored 小红书 connection skipped while it is closed (Owner 2026-12-11) is a notice, not a failure.
    expect(stateTone(own({}), { ...delayed, delayed: false, refreshError: 'PLATFORM_COMING_SOON' })).toBe('warning');
    expect(stateTone(own({ status: 'reauth_required' }), none)).toBe('error');
    // A public-data or manual account with no posts yet is not asked to re-authorize.
    expect(stateTone(own({ source: 'tikhub', platform: 'douyin', postCount: 0 }), none)).toBe('ok');
  });
  it('with no account yet says what can be connected and offers to connect or import', () => {
    const t = text(renderToStaticMarkup(<ConnectionsPanel brands={[]} connections={[]} refresh={new Map()} gold={false}
      onChanged={() => {}} onOpenTab={() => {}} />));
    expect(t).toContain('还没有连接账号');
    expect(t).toContain('海外 9 个平台授权后读取你自己作品的数据');
    expect(t).toContain('连接账号');
    expect(t).toContain('用表格导入');
  });
  it('shows benchmark accounts only to Gold', () => {
    expect(render([])).not.toContain('对标账号（Gold）');
    expect(render([], true)).toContain('对标账号（Gold）');
  });
});

describe('reviews', () => {
  it('shows the automatic switch only to Gold and the reason a week was skipped', () => {
    state.reviews = ok([{ id: 'r1', periodStart: '2026-10-13T00:00:00Z', status: 'skipped', body: null, tables: null,
      notice: '余额不足，未复盘' }]);
    const pro = text(renderToStaticMarkup(<ReviewPanel gold={false} />));
    expect(pro).not.toContain('每周自动复盘');
    expect(pro).toContain('余额不足，未复盘');
    expect(text(renderToStaticMarkup(<ReviewPanel gold />))).toContain('每周自动复盘');
  });
  it('prefers the server notice over the generating label while a claimed review is being settled', () => {
    state.reviews = ok([{ id: 'r2', periodStart: '2026-10-20T00:00:00Z', status: 'claimed', body: null, tables: null,
      notice: '本周复盘已生成，费用正在核对。' }]);
    const settling = text(renderToStaticMarkup(<ReviewPanel gold />));
    expect(settling).toContain('本周复盘已生成，费用正在核对。');
    expect(settling).not.toContain('正在生成…');
    state.reviews = ok([{ id: 'r3', periodStart: '2026-10-20T00:00:00Z', status: 'claimed', body: null, tables: null, notice: null }]);
    expect(text(renderToStaticMarkup(<ReviewPanel gold />))).toContain('正在生成…');
  });
  it('says the weekly review is not open when the review switch is off', () => {
    state.reviews = failed('PUBLISH_MONITOR_REVIEW_DISABLED');
    expect(text(renderToStaticMarkup(<ReviewPanel gold />))).toContain('每周复盘还没有开放。');
  });
  it('does not ask for the reviews at all while the review switch is off', () => {
    state.features = ok({ ownData: true, weeklyReview: false, publish: false });
    expect(text(renderToStaticMarkup(<ReviewPanel gold />))).toContain('每周复盘还没有开放。');
    expect(state.reviewAsked).toEqual([false]);
  });
});

it('uses the same viewer dates as the post list and translates internal coach references', async () => {
  const { reviewReading } = await import('./ReviewPanel');
  const { formatDay } = await import('./labels');
  const first = '2026-10-19T16:00:00Z', last = '2026-10-22T16:00:00Z';
  const reading = reviewReading('归类（见 coach_json）。实验：not_run', {stage: {posts_8w:4, first_post_at:first,last_post_at:last}});
  expect(reading).toContain(formatDay(first));
  expect(reading).toContain(formatDay(last));
  expect(reading).toContain('没有执行');
  expect(reading).not.toMatch(/coach_json|not_run/);
});
