/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
/**
 * What one platform's goal counts. X reports impressions, the video and image platforms report plays. The two are never added
 * together (Owner 2026-12-26, product rule 2): every total in this folder is per metric.
 */
export const GROWTH_METRICS = ['views', 'impressions'] as const;
export type GrowthMetric = (typeof GROWTH_METRICS)[number];

export const GROWTH_PLATFORMS = ['instagram', 'tiktok', 'youtube', 'x'] as const;
export type GrowthPlatform = (typeof GROWTH_PLATFORMS)[number];

export const PLATFORM_METRIC: Readonly<Record<GrowthPlatform, GrowthMetric>> = {
  instagram: 'views', tiktok: 'views', youtube: 'views', x: 'impressions',
};
