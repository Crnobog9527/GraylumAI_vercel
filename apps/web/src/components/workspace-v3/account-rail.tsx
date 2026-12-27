'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { ChevronLeft, ChevronsUpDown, Plus } from 'lucide-react';
import { PlatformCards, type PlatformCardsProps } from './platform-cards';
import styles from './platform-cards.module.css';
import { fansTotal, formatNumber } from './summary-totals';
import type { LoopPageProps } from './loop-page';
import { WeekRail } from './week-rail';
import { workspaceHistory } from './workspace-history';

/** The left column on a computer: the account (press it for all platforms), its platforms' cards, and 添加平台 last. */
export function AccountRail({ onAll, loop, ...cards }: PlatformCardsProps & { onAll: () => void; loop?: LoopPageProps }) {
  const { brand, scope } = cards;
  const fans = fansTotal(brand);
  const count = brand.platforms.length;
  const covered = fans.known < count ? `（${fans.known} 个平台有数据）` : '';
  const one = scope !== null && scope !== 'all';
  return (
    <aside className={styles.rail} aria-label="账号和平台">
      <h1 className="sr-only">{brand.name}</h1>
      <div className={styles.account}>
        <button type="button" className={styles.all} aria-pressed={scope === 'all'} title="看全部平台" onClick={onAll}>
          <i aria-hidden="true">{Array.from(brand.name)[0] ?? ''}</i>
          <span><b>{brand.name}</b>
            <small>{count === 1 ? '1 个平台' : one ? <><ChevronLeft size={13} aria-hidden="true" />看全部平台</>
              : `${count} 个平台${fans.value === null ? '' : ` · ${formatNumber(fans.value)} 粉丝${covered}`}`}</small></span>
        </button>
        {loop && <button type="button" className={styles.swap} onClick={() => loop.open('topics')}>
          <Plus size={14} aria-hidden="true" />新作品</button>}
        <button type="button" aria-label="切换账号" className={styles.swap} data-brand-button=""
          aria-haspopup="dialog" onClick={() => workspaceHistory.openSheet('brands')}>
          <ChevronsUpDown size={16} aria-hidden="true" /></button>
      </div>
      <PlatformCards {...cards}>{loop && <WeekRail {...loop} />}</PlatformCards>
    </aside>
  );
}
