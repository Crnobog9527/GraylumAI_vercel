/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { addDays } from './growth';

// Preserve the original four-week calendar. Never create a backdated slot when confirmation was interrupted.
export function firstPlanDates(start: string, today: string) {
  const dates = Array.from({ length: 12 }, (_, i) => addDays(start, Math.floor(i / 3) * 7 + 1 + (i % 3) * 2))
    .filter(date => date > today);
  const last = addDays(start, 27);
  return dates.length || last <= today ? dates : [last];
}
