/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { ScheduleWall } from '@repo/api/src/shared/growth';
import { calendarDraftsEnabled } from '@/lib/site-config';

export const calendarEnabled = calendarDraftsEnabled();

export function offsetLabel(minutes: number) {
  const n = Math.abs(minutes);
  return 'UTC' + (minutes < 0 ? '−' : '+') + String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0');
}

// Sample both sides of the date, then require each candidate to round-trip to this exact wall minute.
export function offsets(zone: string, day: string | null, time: string | null) {
  if (!day || !time) return [];
  const wall = Date.parse(day + 'T' + time + ':00Z');
  if (!Number.isFinite(wall)) return [];
  const local = new Intl.DateTimeFormat('sv-SE', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const render = (utc: number) => Date.parse(local.format(utc).replace(' ', 'T') + ':00Z');
  const choices = new Set([-36, 0, 36].map(h => {
    const probe = wall + h * 3600000;
    return (render(probe) - probe) / 60000;
  }));
  return [...choices].filter(n => render(wall - n * 60000) === wall);
}

export function wallValue(zone: string, day: string | null, time: string | null): ScheduleWall {
  const choices = offsets(zone, day, time);
  return { day, time, offset: choices.length === 1 ? choices[0]! : null };
}
