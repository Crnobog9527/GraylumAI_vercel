/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderToReadableStream, renderToStaticMarkup } from 'react-dom/server';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  params: new URLSearchParams(),
  profile: {} as Record<string, unknown>,
  onTabChange: undefined as undefined | ((tab: string) => void),
  sidebarAdmin: [] as boolean[],
}));

vi.mock('next/navigation', () => ({ useSearchParams: () => state.params }));
vi.mock('@/trpc/client', () => ({
  trpc: {
    user: { getUserProfile: { useQuery: () => state.profile } },
    // A summary that never finishes: the page must not wait for it (the cards that show it handle it).
    credits: { getCreditsSummary: { useQuery: () => ({ data: undefined, isLoading: true, isError: false }) } },
  },
}));
vi.mock('@/hooks/use-credits', () => ({
  useCreditsBalance: () => ({ credits: 10, status: 'ready', isLoading: false, error: null, refetch: vi.fn() }),
}));
vi.mock('@/hooks/use-banner', () => ({ useBanner: () => ({ banners: [] }) }));
vi.mock('@/hooks/use-profile-prefetch', () => ({ useProfilePrefetch: () => undefined }));
vi.mock('@/components/profile/ProfileShell', () => ({ ProfileShell: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock('@/components/layout/GlobalBanner', () => ({ default: () => null }));
vi.mock('@/components/workspace-v3/try-workspace-link', () => ({ TryWorkspaceLink: () => null }));
vi.mock('@/components/profile/ProfileSidebar', () => ({
  default: ({ activeTab, onTabChange, isAdmin }: { activeTab: string; onTabChange: (tab: string) => void; isAdmin?: boolean }) => {
    state.onTabChange = onTabChange;
    state.sidebarAdmin.push(Boolean(isAdmin));
    return <nav data-active-tab={activeTab} />;
  },
}));
vi.mock('@/components/profile/PersonalInfoCard', () => ({
  UserProfileHeader: ({ user }: { user: { nickname: string; subscription_tier: string } }) => (
    <p>profile-header:{user.nickname}:{user.subscription_tier}</p>
  ),
  CreditsAndSubscriptionCards: () => null,
  UsageStatsCard: () => null,
  QuickActionsCard: () => null,
}));
vi.mock('@/components/profile/SubscriptionCard', () => ({ SubscriptionCard: () => <p>subscription-card</p>, CreditStatsCard: () => null }));
vi.mock('@/components/profile/BillingRecordsCard', () => ({ default: () => null }));
vi.mock('@/components/profile/PaymentNoticeInbox', () => ({ PaymentNoticeInbox: () => null }));
vi.mock('@/components/profile/CreditRecordsCard', () => ({ CreditRecordsCard: () => null }));
vi.mock('@/components/profile/SecuritySettingsCard', () => ({ SecuritySettingsCard: () => <p>security-card</p> }));
vi.mock('@/components/profile/AccountErasureCard', () => ({ AccountErasureCard: () => <p>account-erasure-card</p> }));
vi.mock('@/components/profile/DataUseConsentCard', () => ({ DataUseConsentCard: () => <p>data-use-consent-card</p> }));
const consent = vi.hoisted(() => ({ visible: false }));
vi.mock('@/components/profile/dataUseConsentVisibility', () => ({ get DATA_USE_CONSENT_VISIBLE() { return consent.visible; } }));
vi.mock('@/components/founder/FounderProfileCard', () => ({ FounderProfileCard: () => null }));
vi.mock('@/components/profile/TicketsPanel', () => ({ default: () => null }));

import ProfilePage from './page';

const realProfile = { id: 'u1', email: 'a@example.com', nickname: '小王', membership_level: 'pro', created_at: '2026-01-01',
  reply_language: 'en' };

beforeEach(() => {
  state.params = new URLSearchParams();
  state.sidebarAdmin = [];
  state.profile = { data: realProfile, isLoading: false, error: null, isFetching: false, refetch: vi.fn() };
});

describe('profile page', () => {
  it('shows an explicit failure instead of default membership or name when the profile read fails', () => {
    state.profile = { data: undefined, isLoading: false, error: { message: 'boom' }, isFetching: false, refetch: vi.fn() };
    const html = renderToStaticMarkup(<ProfilePage />);
    expect(html).toContain('role="alert"');
    expect(html).toContain('个人资料读取失败');
    expect(html).toContain('重试');
    expect(html).not.toContain('profile-header');
    expect(html).not.toContain('免费');
    expect(html).not.toContain(':用户:');
  });

  it('fails closed on every tab, not just the profile tab', () => {
    state.params = new URLSearchParams('tab=security');
    state.profile = { data: undefined, isLoading: false, error: { message: 'boom' }, isFetching: false, refetch: vi.fn() };
    const html = renderToStaticMarkup(<ProfilePage />);
    expect(html).not.toContain('security-card');
    expect(html).not.toContain('account-erasure-card');
    expect(html).not.toContain('data-use-consent-card');
  });

  it('renders real profile data when the read succeeds', () => {
    const html = renderToStaticMarkup(<ProfilePage />);
    expect(html).toContain('profile-header:小王:pro');
    // CHAT-LANGUAGE (Owner 2026-10-25): the language is switched only in the top bar, not on this page.
    expect(html).not.toContain('语言：');
    expect(html).not.toContain('animate-spin');
    expect(html).not.toContain('role="alert"');
  });

  async function openedTabHtml() {
    const stream = await renderToReadableStream(<ProfilePage />);
    await stream.allReady;
    return new Response(stream).text();
  }

  it('selects the tab from the address so header links switch tabs', async () => {
    state.params = new URLSearchParams('tab=security');
    const html = await openedTabHtml();
    expect(html).toContain('data-active-tab="security"');
    expect(html).toContain('security-card');
    expect(html).toContain('account-erasure-card');
  });

  it('hides the data-use consent card by default and shows it again when the switch is on', async () => {
    state.params = new URLSearchParams('tab=security');
    expect(await openedTabHtml()).not.toContain('data-use-consent-card');
    consent.visible = true;
    try {
      expect(await openedTabHtml()).toContain('data-use-consent-card');
    } finally {
      consent.visible = false;
    }
  });

  it('falls back to the profile tab for unknown tabs', () => {
    state.params = new URLSearchParams('tab=settings');
    expect(renderToStaticMarkup(<ProfilePage />)).toContain('data-active-tab="profile"');
  });

  it('switches tab through Next-synced history so the page follows the address', () => {
    renderToStaticMarkup(<ProfilePage />);
    const replaceState = vi.fn();
    vi.stubGlobal('window', {
      location: { href: 'https://x.test/app/profile?tab=subscription&checkout=success' },
      history: { state: { __NA: true }, replaceState },
    });
    try {
      state.onTabChange?.('security');
    } finally {
      vi.unstubAllGlobals();
    }
    // Passing Next's own state (with __NA) makes its patched replaceState skip the useSearchParams sync.
    expect(replaceState).toHaveBeenCalledWith(null, '', '/app/profile?tab=security&checkout=success');
  });
});

// Owner 2026-11-12: the account-security tab no longer carries the "Cookie 和统计设置" card; the footer's "Cookie 设置" stays,
// because a visitor must keep a place to withdraw the statistics consent.
describe('the Cookie settings card', () => {
  const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');

  it('is gone from the profile center', () => {
    const page = read('./page.tsx') + read('../../../../components/profile/SecuritySection.tsx');
    expect(page).not.toContain('<CookieSettingsCard');
    expect(page).not.toContain("from '@/components/analytics/CookieSettingsCard'");
    expect(existsSync(fileURLToPath(new URL('../../../../components/analytics/CookieSettingsCard.tsx', import.meta.url)))).toBe(false);
  });

  it('leaves the footer link of the public pages, and what it opens, in place', () => {
    expect(read('../../../../components/public-site/PublicShell.tsx')).toContain('<ConsentPreferenceLinks');
    const links = read('../../../../components/analytics/ConsentPreferenceLinks.tsx');
    expect(links).toContain("'zh-Hans': 'Cookie 设置'");
    expect(links).toContain('openConsentPreferences');
  });
});

// Owner 2026-11-13: an admin signed in to the profile center had no way into the admin console (the workbench header that carried
// the link is no longer on these pages). The link is shown to admins only; /admin itself still checks the role on the server.
describe('admin console entry', () => {
  it('is offered to an admin on the desktop menu and the phone list', () => {
    state.profile = { ...state.profile, data: { ...realProfile, role: 'admin' } };
    const html = renderToStaticMarkup(<ProfilePage />);
    // The closed drawer renders nothing; the desktop menu is the one sidebar drawn here.
    expect(state.sidebarAdmin).toEqual([true]);
    expect(html).toContain('data-testid="profile-hub-admin-entry"');
    expect(html).toContain('href="/admin"');
  });

  it('is not offered to anyone else', () => {
    for (const role of ['user', undefined]) {
      state.sidebarAdmin = [];
      state.profile = { ...state.profile, data: { ...realProfile, role } };
      const html = renderToStaticMarkup(<ProfilePage />);
      expect(state.sidebarAdmin).toEqual([false]);
      expect(html).not.toContain('profile-hub-admin-entry');
      expect(html).not.toContain('管理后台');
    }
  });
});
