'use client';

import { memo } from 'react';
import Link from 'next/link';
import { LogOut, Shield, Plug } from 'lucide-react';
import { FounderBadge } from '@/components/founder/FounderBadge';
import type { ProfileTab } from '@/lib/profile-tabs';
import { PROFILE_MENU_ITEMS as menuItems, useProfileLogout } from './profile-menu';

export type { ProfileTab };

const ADMIN_ENTRY_CLASS = 'w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium rounded-lg transition-colors duration-200 '
  + 'motion-reduce:transition-none hover:bg-[var(--gl-surface-warm,#faf9f5)] hover:text-[var(--text-primary)]';

interface ProfileSidebarProps {
  activeTab: ProfileTab;
  onTabChange: (tab: ProfileTab) => void;
  mobile?: boolean;
  /** An admin's way into the admin console (Owner 2026-11-13). Only the link: /admin still checks the role on the server. */
  isAdmin?: boolean;
}

const ProfileSidebar = memo(function ProfileSidebar({
  activeTab,
  onTabChange,
  mobile = false,
  isAdmin = false,
}: ProfileSidebarProps) {
  const { pending: isLoggingOut, run: handleLogout } = useProfileLogout();

  return (
    <div
      className={mobile ? "w-full rounded-none p-4" : "w-56 shrink-0 hidden md:block p-4 h-fit"}
      style={mobile ? undefined : {
        background: 'var(--bg-primary)',
        border: '1px solid var(--border-primary)',
        borderRadius: 12,
      }}
    >
      <div className="mb-6">
        <h2
          className="text-base font-bold px-2 mb-4"
          style={{ color: 'var(--text-primary)' }}
        >
          个人中心
        </h2>
        <div className="mb-3 px-2 empty:hidden"><FounderBadge /></div>
        <nav className="space-y-1">
          {menuItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;

            return (
              <button
                key={item.id}
                onClick={() => onTabChange(item.id)}
                className="w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium rounded-lg transition-[background-color,border-color,color] duration-200 motion-reduce:transition-none hover:bg-[var(--gl-surface-warm,#faf9f5)] hover:text-[var(--text-primary)]"
                style={{
                  background: isActive ? 'var(--gl-accent-selected, #faf4e5)' : 'transparent',
                  color: isActive ? 'var(--text-primary)' : 'var(--text-secondary)',
                  border: '1px solid transparent'
                }}
              >
                <Icon className="h-4 w-4" />
                {item.label}
              </button>
            );
          })}
          {/* 集成 moved here from the workspace rail (Owner 2026-12-20, g-graylum#1208): its own page, reached from 个人中心. */}
          <Link prefetch={false} href="/app/integrations"
            className="w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium rounded-lg hover:bg-[var(--gl-surface-warm,#faf9f5)]"
            style={{ color: 'var(--text-secondary)', border: '1px solid transparent' }}>
            <Plug className="h-4 w-4" />集成</Link>
        </nav>
      </div>

      <div className="pt-4" style={{ borderTop: '1px solid var(--border-primary)' }}>
        {isAdmin && (
          <Link
            prefetch={false}
            href="/admin"
            data-testid="profile-admin-entry"
            className={ADMIN_ENTRY_CLASS}
            style={{ color: 'var(--text-secondary)' }}
          >
            <Shield className="h-4 w-4" />
            管理后台
          </Link>
        )}
        <button
          onClick={handleLogout}
          disabled={isLoggingOut}
          className="w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium transition-colors duration-200 motion-reduce:transition-none disabled:opacity-50 hover:text-[var(--error)]"
          style={{ color: 'var(--text-tertiary)' }}
        >
          <LogOut className="h-4 w-4" />
          {isLoggingOut ? '退出中...' : '退出登录'}
        </button>
      </div>
    </div>
  );
});

export default ProfileSidebar;
