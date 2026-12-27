'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { Plus } from 'lucide-react';
import { PlatformIcon } from './platform-icon';
import { accountDisplayName, PLATFORM_IDS, PLATFORMS } from './platforms';
import styles from './platform-cards.module.css';
import { formatChange, formatNumber, leftOut, monthRange, noPosts, platformMonth, unreadPlatforms } from './summary-totals';
import { workspaceHistory } from './workspace-history';
import type { BrandSummary, PlatformAccount, PlatformId, PlatformScope } from './workspace-types';

export type PlatformCardsProps = {
  brand: BrandSummary; asOf: string;
  /** What the account pages look at; null when no account page is open: then no card is pressed, and a card enters the account. */
  scope: PlatformScope | null;
  onPick: (platform: PlatformId) => void;
};

function PlatformCard({ account, brand, asOf, on, small, onPick }: {
  account: PlatformAccount; brand: BrandSummary; asOf: string; on: boolean; small: boolean; onPick: () => void;
}) {
  const { platform, fans, weekNewFans } = account;
  const name = accountDisplayName(account.name, brand.name);
  const handle = account.handle && accountDisplayName(account.handle, '');
  const words = PLATFORMS[platform];
  const { posts, reach, likes } = platformMonth(brand, platform, asOf);
  const numbers = [
    [formatNumber(reach.value), words.monthReach], [formatNumber(likes.value), words.monthLikes], [formatNumber(posts), words.monthPosts],
  ].slice(posts ? 0 : 3).concat([[formatChange(weekNewFans), '本周新增']]);
  const none = posts ? null : noPosts(brand, platform, asOf);
  const left = [leftOut(platform, { reach, likes }), posts && unreadPlatforms(brand, platform, asOf).length ? '作品还没读全，可能偏少' : null]
    .filter(Boolean).join('；');
  const label = [`${words.name}，${name}，${words.fans} ${formatNumber(fans)}`, `本月 ${monthRange(asOf).label}`, none,
    ...numbers.map(([value, what]) => `${what} ${value}`), left].filter(Boolean).join('，');
  return (
    <button type="button" className={styles.card} data-platform={platform} data-small={small && !on ? '' : undefined} aria-pressed={on} onClick={onPick}
      title={on ? '再点一次回到全部平台' : `只看 ${words.name}`}
      aria-label={`${label}。${on ? '正在只看它，再点一次回到全部平台' : '点一下只看它'}`}>
      <span className={styles.top}>
        <span className={styles.face}><i>{Array.from(name)[0] ?? ''}</i><em><PlatformIcon platform={platform} size={10} /></em></span>
        <span className={styles.who}><b>{name}</b>{handle && <small>{handle}</small>}</span>
        <span className={styles.fans}><b data-none={fans === null ? '' : undefined}>{formatNumber(fans)}</b><small>{words.fans}</small></span>
      </span>
      <span className={styles.numbers}>
        {none && <small className={styles.none}>{none}</small>}
        {numbers.map(([value, what]) => (
          <span key={what} data-up={what === '本周新增' && (weekNewFans ?? 0) > 0 ? '' : undefined}><b>{value}</b><small>{what}</small></span>
        ))}
        {left && <small className={styles.left}>{left}</small>}
      </span>
    </button>
  );
}

/** One card per connected platform, with the dates the month's numbers cover and, last, the way to add a platform. */
export function PlatformCards({ brand, asOf, scope, onPick, children }: PlatformCardsProps & { children?: React.ReactNode }) {
  const connected = brand.platforms.map(account => account.platform);
  return (
    <>
      <p className={styles.month}>本月：{monthRange(asOf).label}发布的作品</p>
      <div className={styles.cards} role="group" aria-label="各平台的账号">
        {brand.platforms.map(account => (
          <PlatformCard key={account.platform} account={account} brand={brand} asOf={asOf} on={scope === account.platform}
            small={brand.platforms.length > 2} onPick={() => onPick(account.platform)} />
        ))}
        {children}
        {PLATFORM_IDS.some(id => !connected.includes(id)) && (
          <button type="button" className={styles.add} onClick={() => workspaceHistory.openSheet('platforms')}>
            <Plus size={15} aria-hidden="true" />添加平台</button>
        )}
      </div>
    </>
  );
}
