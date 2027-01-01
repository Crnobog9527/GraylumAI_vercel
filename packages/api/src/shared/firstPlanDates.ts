/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { addDays } from './growth';

// Preserve the original four-week calendar. Never create a backdated slot when confirmation was interrupted.
export function firstPlanDates(start: string, today: string) {
  const dates = Array.from({ length: 12 }, (_, i) => addDays(start, Math.floor(i / 3) * 7 + 1 + (i % 3) * 2))
    .filter(date => date > today);
  const last = addDays(start, 27);
  return dates.length || last <= today ? dates : [last];
}

export type PlanTopic = { title: string; pillar?: string };

// The model may abbreviate a pillar or return its number. Preserve the topic as unlabelled.
export function reportPillar(value: unknown, directions: readonly string[]) {
  const name = typeof value === 'string' ? value.trim() : '';
  return directions.includes(name) ? name : '';
}

// Opening a work accepts 160 UTF-16 units even though a plan can store 200.
export function reportTopics(topics: readonly PlanTopic[], directions: string[]) {
  return topics.flatMap(topic => {
    const title = typeof topic?.title === 'string' ? topic.title.trim() : '';
    if (!title || title.length > 160) return [];
    return [{ title, pillar: reportPillar(topic.pillar, directions) }];
  });
}

const questions = [
  '第一次尝试，先做哪一步？', '两种常见做法，怎么选？', '最容易在哪一步出错？',
  '时间有限，哪些步骤不能省？', '同样的做法，为什么结果不同？', '怎么判断自己做对了？',
  '从头到尾做一次，要准备什么？', '预算有限，第一笔钱花在哪？',
];

function suggestions(direction: string) {
  return ['', '新手篇 · ', '实操篇 · '].flatMap(prefix => questions.map(q => direction + ' · ' + prefix + q));
}

export function suggestedQuestion(title: string, direction: string) {
  return suggestions(direction).includes(title);
}

// Keep explicit topic/pillar pairs together. Older reports had only an ordered list.
// A reduced cadence can carry the last untried directions into weeks three and four.
export function firstPlanTopics(start: string, dates: string[], directions: string[], firstTitle: string,
  topics: readonly PlanTopic[] = [], reduced = false) {
  const cutoff = addDays(start, 14);
  const used = new Set<string>();
  const reserved = new Set(topics.map(t => t.title));
  const available = (t: PlanTopic) => !used.has(t.title);
  return dates.map((plannedOn, i) => {
    const trial = plannedOn < cutoff || (reduced && i < directions.length);
    const direction = trial ? directions[i % directions.length]! : null;
    // Preserve the agreed first topic even when confirmation resumes very late.
    let title: string | null = i === 0 ? firstTitle : null;
    if (i && direction) {
      const match = topics.find(t => t.pillar === direction && available(t)) ?? topics.find(t => !t.pillar && available(t));
      if (match) title = match.title;
      else {
        // At most 12 report titles and 7 previous trials can be reserved.
        const choices = suggestions(direction);
        const offset = i - 1;
        title = [...choices.slice(offset), ...choices.slice(0, offset)].find(t => !used.has(t) && !reserved.has(t))!;
      }
    }
    if (title) used.add(title);
    return { plannedOn, direction, title };
  });
}
