/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
export function monthDay(day: string) {
  return Number(day.slice(5, 7)) + '月' + Number(day.slice(8, 10)) + '日'
}

export function displayDate(day: string) {
  const date = new Date(day.slice(0, 10) + 'T00:00:00Z')
  if (Number.isNaN(date.getTime())) return day
  return `${monthDay(day)} 周${'日一二三四五六'[date.getUTCDay()]}`
}
