'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import Link from 'next/link';
import { Check } from 'lucide-react';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { OLD_WORKSPACE_PATH } from './global-menu';
import { PlatformIcon } from './platform-icon';
import { PLATFORM_IDS, PLATFORMS } from './platforms';
import { workspaceHistory, type WorkspaceSheet } from './workspace-history';
import type { BrandSummary } from './workspace-types';
import styles from './workspace-v3.module.css';

/** The brand's page is built anew, so the button that opened the sheet is gone: the focus goes to the same button of the new one. */
function focusBrandButton(event: Event) {
  const button = [...document.querySelectorAll<HTMLElement>('[data-brand-button]')].find(element => element.offsetParent);
  if (!button) return;
  event.preventDefault();
  button.focus();
}

/** 切换账号 and 添加平台: a phone's bottom sheet, a small dialog on a wider screen. Back closes them. */
export function AccountSheets({ sheet, brands, brand, onBrand }: {
  sheet: WorkspaceSheet | null; brands: readonly BrandSummary[]; brand: BrandSummary; onBrand: (id: string) => void;
}) {
  const close = (next: boolean) => { if (!next) workspaceHistory.closeSheet(); };
  const missing = PLATFORM_IDS.filter(id => !brand.platforms.some(account => account.platform === id));
  return (
    <>
      <Sheet open={sheet === 'brands'} onOpenChange={close}>
        <SheetContent tone="light" side="bottom" className={styles.sheet} onCloseAutoFocus={focusBrandButton}>
          <SheetTitle className={styles.sheetTitle}>切换账号</SheetTitle>
          <SheetDescription className="sr-only">选择要看的账号</SheetDescription>
          <div className={styles.sheetList}>
            {brands.map(({ id, name, platforms }) => (
              <button key={id} type="button" aria-current={id === brand.id ? 'true' : undefined}
                onClick={() => (id === brand.id ? workspaceHistory.closeSheet() : onBrand(id))}>
                <span>
                  <b>{name}</b>
                  <small>{platforms.map(account => PLATFORMS[account.platform].name).join('、') || '还没有平台'}</small>
                </span>
                {id === brand.id && <Check size={18} aria-hidden="true" />}
              </button>
            ))}
          </div>
        </SheetContent>
      </Sheet>
      <Sheet open={sheet === 'platforms'} onOpenChange={close}>
        <SheetContent tone="light" side="bottom" className={styles.sheet}>
          <SheetTitle className={styles.sheetTitle}>添加平台</SheetTitle>
          <SheetDescription className={styles.sheetNote}>新版的添加平台还在制作，现在不能在这里添加。要连接账号，请先到旧版。</SheetDescription>
          <ul className={styles.sheetPlatforms} aria-label="还没添加的平台">
            {missing.map(id => <li key={id}><PlatformIcon platform={id} size={18} />{PLATFORMS[id].name}</li>)}
          </ul>
          <Link replace prefetch={false} href={OLD_WORKSPACE_PATH} className={styles.sheetAction}>去旧版</Link>
        </SheetContent>
      </Sheet>
    </>
  );
}
