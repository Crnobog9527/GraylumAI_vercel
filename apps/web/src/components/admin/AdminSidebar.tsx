'use client';

import React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@/lib/utils';
import { resolveSiteName } from '@/lib/site-config';
import { trpc } from '@/trpc/client';
import { ChevronLeft, Shield } from 'lucide-react';
import { Button } from "@/components/ui/button";
import { adminMenuGroups, getAdminPageMeta } from './adminNav';

export { getAdminPageMeta };

export default function AdminSidebar({
  mobile = false,
  onNavigate,
}: {
  mobile?: boolean;
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  const activeHref = getAdminPageMeta(pathname).href;
  const { data: systemSettings } = trpc.settings.getSystemSettings.useQuery();
  const siteName =
    typeof systemSettings?.site_name === 'string' && systemSettings.site_name.trim()
      ? systemSettings.site_name.trim()
      : resolveSiteName();

  return (
    <div
      className={cn(
        "flex flex-col",
        // The list is longer than a screen. The sidebar itself is exactly one screen high (the phone drawer's height, or the
        // window's on a desktop, where it stays in place while the page scrolls); the entries scroll inside it and
        // 返回应用 stays in view.
        mobile ? "w-full h-full min-h-0" : "hidden md:flex w-64 h-screen sticky top-0 shrink-0"
      )}
      style={{ background: 'var(--bg-primary)', borderRight: '1px solid var(--border-primary)' }}
    >
      {/* Header */}
      <div
        className={cn("shrink-0 p-6", mobile && "pb-4")}
        style={{ borderBottom: '1px solid var(--border-primary)' }}
      >
        <div className="flex items-center gap-3">
          <div
            className="p-2 rounded-lg"
            style={{ background: 'linear-gradient(135deg, var(--color-primary) 0%, var(--color-secondary) 100%)' }}
          >
            <Shield className="h-5 w-5 text-black" />
          </div>
          <div>
            <h1 className="font-bold" style={{ color: 'var(--text-primary)' }}>管理后台</h1>
            <p className="text-xs" style={{ color: 'var(--text-tertiary)' }}>{siteName} 控制面板</p>
          </div>
        </div>
      </div>

      {/* Navigation */}
      <nav className="flex-1 min-h-0 p-4 overflow-y-auto overscroll-contain" aria-label="后台栏目">
        {adminMenuGroups.map((group, index) => (
          <div key={group.title || 'pinned'} className={cn("space-y-1", index > 0 && "mt-5")}>
            {group.title && (
              <h2 className="px-3 pb-1 text-xs font-medium" style={{ color: 'var(--text-tertiary)' }}>
                {group.title}
              </h2>
            )}
            {group.items.map((item) => {
              const Icon = item.icon;
              // 一个页面只高亮一个入口：带 # 的页内定位和上级栏目都不抢高亮
              const isActive = item.href === activeHref;

              return (
                <Link key={item.href} href={item.href} onClick={onNavigate}>
                  <Button
                    variant="ghost"
                    className={cn(
                      "w-full justify-start gap-3 h-10 text-sm font-medium transition-[background-color,color,border-color] duration-200 motion-reduce:transition-none",
                      isActive
                        ? "bg-[var(--color-primary-20)] text-[var(--color-primary)] hover:bg-[var(--color-primary-30)]"
                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-tertiary)] hover:text-[var(--text-primary)]"
                    )}
                    aria-current={isActive ? 'page' : undefined}
                  >
                    <Icon className="h-5 w-5" />
                    {item.name}
                  </Button>
                </Link>
              );
            })}
          </div>
        ))}
      </nav>

      {/* Footer */}
      <div
        className="shrink-0 p-4 space-y-2"
        style={{ borderTop: '1px solid var(--border-primary)' }}
      >
        <Link href="/app" onClick={onNavigate}>
          <Button
            variant="outline"
            className="w-full justify-start gap-3 border-[var(--border-primary)] text-[var(--text-secondary)] hover:bg-[var(--bg-tertiary)] hover:text-[var(--text-primary)]"
          >
            <ChevronLeft className="h-4 w-4" />
            返回应用
          </Button>
        </Link>
      </div>
    </div>
  );
}
