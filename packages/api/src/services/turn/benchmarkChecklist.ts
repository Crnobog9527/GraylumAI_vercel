/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { HostTurnContext } from './agent/hostTurn';
import { requiresBenchmarkResearch } from './research/researchAdmissionGuard';
import { linksIn, parseProfileLink, youtubeHandlesIn } from '../research/tools/accountLinks';
import { withScheme } from '../../shared/profileLinks';

// The active round's confirmed, user-supplied homepage field only. Never use model suggestions, bare IDs or other fields.
export function benchmarkInput(host: HostTurnContext, words: string) {
  if (!requiresBenchmarkResearch(host) || host.opening || host.stepSummary || host.researchRefresh) return words;
  const field = host.checklist.flatMap(s => s.fields).find(f => f.id === 'benchmarks');
  if (field?.status !== 'confirmed' || field.hasPendingSuggestion || !field.value ||
      (field.source !== 'user' && field.basis !== 'user_statement')) return words;
  // linksIn stops at non-ASCII characters. Never authorize the ASCII prefix of a longer channel name.
  const links = linksIn(withScheme(field.value)).filter(link => parseProfileLink(link));
  for (const { account } of youtubeHandlesIn(field.value)) links.push('https://youtube.com/' + account);
  return links.length ? [words, ...links].join('\n') : words;
}
