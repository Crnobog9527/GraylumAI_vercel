/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { PlatformId } from './workspace-types';

const PATHS = {
  instagram: <><rect x="3" y="3" width="18" height="18" rx="5" /><circle cx="12" cy="12" r="4" /><path d="M17.2 6.8h.01" /></>,
  tiktok: <><path d="M14 3v11.5a4 4 0 1 1-4-4" /><path d="M14 3c.4 3 2.4 5 5.5 5.2" /></>,
  youtube: <><rect x="2" y="5" width="20" height="14" rx="4" /><path d="m10 9 5 3-5 3z" /></>,
  x: <><path d="M4 4l16 16" /><path d="M20 4 4 20" /></>,
} satisfies Record<PlatformId, React.ReactNode>;

export function PlatformIcon({ platform, size = 16 }: { platform: PlatformId; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"
      strokeLinejoin="round" aria-hidden="true">{PATHS[platform]}</svg>
  );
}
