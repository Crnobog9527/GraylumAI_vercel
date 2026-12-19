/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { channel, ChannelBadge } from "../research/candidate-card";
import { platformLabel } from "../research/research-model";
import type { SessionCard } from "../research/research-session-model";
import type { CandidateOption } from "../research/selection-card-model";

// One conversation's confirmed selections only. Ambiguous names stay text; a card's evidence never
// attaches to an unconfirmed option or to the same spelling on a different platform.
export type ChannelIndex = Map<string, { option: CandidateOption; name: string } | null>;
export function indexChannels(cards: readonly SessionCard[]): ChannelIndex {
  const index: ChannelIndex = new Map();
  for (const { card, confirmation } of cards) {
    if (card.kind !== "candidates" || confirmation?.kind !== "candidates" || confirmation.cardId !== card.cardId) continue;
    card.options.forEach((option, position) => {
      const { account, platform } = option;
      if (!option.selectable || !confirmation.items.some(item => item.id === option.id && item.platform === platform
        && item.account === account && item.evidenceRef === option.evidenceRef)) return;
      const { name, href } = channel(option, position);
      const aliases = [account, platformLabel(platform) + " " + account];
      if (option.label && option.label.startsWith(name)) aliases.push(name, platformLabel(platform) + " " + name);
      if (href) aliases.push(href, href.replace("www.", ""));
      for (const key of aliases) {
        const previous = index.get(key);
        const same = previous?.option.account === account && previous.option.platform === platform;
        index.set(key, previous === undefined || same ? { option, name } : null);
      }
    });
  }
  return index;
}

export function channelText(value: string, channels?: ChannelIndex) {
  if (!channels?.size || !value) return value;
  const parts = value.split(/([\n、；;，]+)/).map(part => {
    const item = part.trim();
    const key = /^https:\/\/(www\.)?youtube\.com\//.test(item) ? item.split(/[?#]/)[0].replace(/\/$/, "") : item;
    return channels.get(key) ?? part;
  });
  return parts.map((part, i) => {
    if (typeof part !== "string") return <ChannelBadge key={i} {...part}/>;
    if (i % 2 && (typeof parts[i - 1] !== "string" || typeof parts[i + 1] !== "string")) return null;
    return part;
  });
}
