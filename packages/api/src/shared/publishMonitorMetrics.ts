/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// Post for Me PlatformPostDto.metrics and *PostMetricsDto, https://api.postforme.dev/openapi.json.
// Only documented aliases. Keep raw keys (including unverified fields) for attribution and later checks.
// X public totals already cover organic distribution. Quotes are a separate action, not retweets.
const aliases: Record<string, Record<string, string>> = {
  x: { impressions: 'public_metrics.impression_count', likes: 'public_metrics.like_count', comments: 'public_metrics.reply_count',
    shares: 'public_metrics.retweet_count', saves: 'public_metrics.bookmark_count', quotes: 'public_metrics.quote_count' },
  tiktok: { views: 'view_count', likes: 'like_count', comments: 'comment_count', shares: 'share_count' },
  tiktok_business: { views: 'video_views', saves: 'favorites', followers_gained: 'new_followers',
    profile_visits: 'profile_views', avg_watch_seconds: 'average_time_watched' },
  instagram: { saves: 'saved', followers_gained: 'follows', avg_watch_seconds: 'ig_reels_avg_watch_time' },
  youtube: { avg_watch_seconds: 'averageViewDuration', avg_watch_pct: 'averageViewPercentage', followers_gained: 'subscribersGained' },
  facebook: { views: 'video_views', likes: 'reactions_like' },
  threads: { comments: 'replies' },
  linkedin: { impressions: 'impressionCount', views: 'videoView', likes: 'likeCount', comments: 'commentCount', shares: 'shareCount' },
  pinterest: { impressions: 'lifetime_metrics.impression', views: 'lifetime_metrics.video_views', saves: 'lifetime_metrics.save',
    comments: 'lifetime_metrics.comment' },
  bluesky: { likes: 'likeCount', comments: 'replyCount', shares: 'repostCount' },
};

// Average percentage watched is not completion. Keep TikTok full_video_watched_rate raw until its scale is verified.
const divisors: Record<string, number> = { ig_reels_avg_watch_time: 1000, averageViewPercentage: 100 };

export const metricAliases = new Map(Object.values(aliases).flatMap(fields =>
  Object.entries(fields).map(([name, key]) => [key, { name, divisor: divisors[key] ?? 1 }] as const)));

// Documented omissions in Post for Me's post feeds. Other sources may supply the same metrics.
export function notProvided(platform: string, source: string | undefined, metric: string) {
  if (source !== 'postforme') return false;
  if (metric === 'followers') return true;
  if (metric === 'saves') return ['tiktok', 'youtube', 'facebook', 'threads', 'linkedin', 'bluesky'].includes(platform);
  if (platform === 'pinterest') return metric === 'likes' || metric === 'shares';
  return platform === 'bluesky' && metric === 'views';
}

export function platformMetrics(platform: string, raw: Record<string, number>, missing: string[] = []) {
  const metrics = { ...raw };
  const missingFields = new Set(missing);
  for (const [name, key] of Object.entries(aliases[platform] ?? {})) {
    if (missingFields.has(key)) missingFields.add(name);
    else if (raw[key] !== undefined) metrics[name] = raw[key] / (divisors[key] ?? 1);
  }
  for (const key of missingFields) delete metrics[key];
  return { metrics, missingFields: [...missingFields].sort() };
}

// Older imports and public X receipts called the audience count "views". Read it once under the platform's
// audience column. Keep the stored snapshot unchanged and never relabel a documented LinkedIn video play.
export function reviewMetrics(platform: string, raw: Record<string, number>, missing: string[] = []) {
  const result = platformMetrics(platform, raw, missing);
  const { metrics, missingFields } = result;
  if ((platform === 'x' || (platform === 'linkedin' && raw.videoView === undefined))
    && metrics.impressions === undefined && metrics.views !== undefined && !missingFields.includes('impressions')) {
    metrics.impressions = metrics.views;
    delete metrics.views;
  }
  // Only the original snapshot needs the provider alias. A review must not count or display the same fact twice.
  for (const key of Object.values(aliases[platform] ?? {})) delete metrics[key];
  result.missingFields = missingFields.filter(key => !Object.values(aliases[platform] ?? {}).includes(key));
  return result;
}
