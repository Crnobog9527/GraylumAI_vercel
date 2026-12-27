/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
export function displayDate(day: string) {
  const date = new Date(day.slice(0, 10) + 'T00:00:00Z')
  if (Number.isNaN(date.getTime())) return day
  return `${date.getUTCMonth() + 1}月${date.getUTCDate()}日 周${'日一二三四五六'[date.getUTCDay()]}`
}
