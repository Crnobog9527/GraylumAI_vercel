/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it } from 'vitest';
import { offsets, offsetLabel, wallValue } from './time';

it('requires the actual offset at a DST fold and refuses a gap, independent of the browser zone', () => {
  const ny = 'America/New_York';
  expect(offsets(ny, '2032-03-14', '02:15')).toEqual([]);
  expect(offsets(ny, '2032-11-07', '01:30')).toEqual([-240, -300]);
  expect(wallValue(ny, '2032-11-07', '01:30').offset).toBeNull();
  expect(offsets('Asia/Kathmandu', '2032-01-01', '00:15')).toEqual([345]);
  expect(offsetLabel(345)).toBe('UTC+05:45');
  expect(wallValue('UTC', '2032-01-01', null).offset).toBeNull();
});
