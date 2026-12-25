'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { PlatformIcon } from './platform-icon';
import { PLATFORMS } from './platforms';
import styles from './platform-cards.module.css';
import type { PlatformId, PlatformScope } from './workspace-types';

/** 全部平台 or one of them, in the account's row. The same choice as the cards'. Nothing to choose with a single platform. */
export function PlatformSwitch({ platforms, scope, onScope }: {
  platforms: readonly PlatformId[]; scope: PlatformScope; onScope: (scope: PlatformScope) => void;
}) {
  if (platforms.length < 2) return null;
  return (
    <div className={styles.switch} role="group" aria-label="看哪个平台">
      <button type="button" data-platform="all" aria-pressed={scope === 'all'} onClick={() => onScope('all')}>全部平台</button>
      {platforms.map(id => (
        <button key={id} type="button" data-platform={id} aria-pressed={scope === id} aria-label={PLATFORMS[id].name} title={`只看 ${PLATFORMS[id].name}`}
          onClick={() => onScope(id)}><PlatformIcon platform={id} size={15} /><span>{PLATFORMS[id].name}</span></button>
      ))}
    </div>
  );
}
