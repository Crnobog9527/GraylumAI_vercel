/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { CurrentPlan } from './positioning/current-plan';
import { InterviewEntry } from './positioning/interview';
import { PlatformCards, type PlatformCardsProps } from './platform-cards';
import { PLATFORMS } from './platforms';
import { formatNumber, monthRange, NO_DATA, scopeMonth, type Total } from './summary-totals';
import type { PlatformScope } from './workspace-types';
import styles from './workspace-v3.module.css';

const shown = ({ value, posts }: Total) => (posts ? formatNumber(value) : '还没发');
const left = ({ value, missing }: Total) => (value !== null && missing ? `有 ${missing} 条${NO_DATA}，没算进去` : null);

/** This month over the platforms in view: works, views and impressions, each on its own. */
function MonthTotals({ brand, asOf, scope }: { brand: PlatformCardsProps['brand']; asOf: string; scope: PlatformScope }) {
  const { works, views, impressions } = scopeMonth(brand, scope, asOf);
  const names = (reach: 'views' | 'impressions') => brand.platforms.map(account => PLATFORMS[account.platform])
    .filter(platform => platform.reach === reach).map(platform => platform.name).join('、');
  return (
    <section className={styles.month} aria-label="本月数字">
      <h3>本月<small>{monthRange(asOf).label}</small></h3>
      <dl>
        <div><dt>发布的作品</dt><dd>{works} 条</dd></div>
        {views && <div><dt>播放</dt><dd>{shown(views)}</dd><dd className={styles.note}>{left(views)}</dd></div>}
        {impressions && <div><dt>展示</dt><dd>{shown(impressions)}</dd><dd className={styles.note}>{left(impressions)}</dd></div>}
      </dl>
      {views && impressions && <p>播放来自 {names('views')}，展示来自 {names('impressions')}。两种数字不一样，分开算，不相加。</p>}
    </section>
  );
}

/** On screens without the left column the platforms' cards are here, under 今日. */
export function GoalsPage({ scope, live, ...cards }: PlatformCardsProps & { scope: PlatformScope; live: boolean }) {
  return (
    <>
      <section className={styles.placeholder}><h2>目标</h2>
        {live ? <CurrentPlan businessId={cards.brand.id} scope={scope} /> : <p>这一页还在制作。</p>}
      </section>
      {cards.brand.id === 'sample-bakery' && (scope === 'all' || scope === 'instagram') && <InterviewEntry />}
      <div className={styles.compactOnly}>
        <section className={styles.placeholder}><h3>今日</h3><p>今天要做的事会放在这里，还在制作。</p></section>
        <PlatformCards scope={scope} {...cards} />
      </div>
      <MonthTotals brand={cards.brand} asOf={cards.asOf} scope={scope} />
    </>
  );
}
