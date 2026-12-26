/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { VideoStep, fileIssue, playable } from './video';

it('checks type and size before allocating a preview', () => {
  for (const type of ['video/mp4', 'video/webm']) {
    expect(fileIssue({ type, size: 0 })).toBeTruthy();
    expect(fileIssue({ type, size: 200_000_000 })).toBe('');
    expect(fileIssue({ type, size: 200_000_001 })).toBeTruthy();
  }
  expect(fileIssue({ type: 'image/png', size: 10 })).toBeTruthy();
});
it('requires a video frame and a known, positive duration', () => {
  const media = { videoWidth: 720, videoHeight: 1280, duration: 22.2 };
  expect(playable(media)).toBe(true);
  for (const bad of [{videoWidth:0},{videoHeight:0},{duration:0},{duration:NaN},{duration:Infinity}]) {
    expect(playable({...media, ...bad})).toBe(false);
  }
});

it('requires explicit confirmation to reuse an existing recording for a different script', () => {
  const saved = { id: 'one', contentVersionId: 'v1', seconds: 2, file: new File(['clip'], 'clip.webm') };
  const onBind = () => { throw new Error('unexpected automatic bind'); };
  const render = (version: string) => renderToStaticMarkup(createElement(VideoStep, { version, saved, onBind }));
  expect(render('v1')).not.toContain('成片就是现在这一版');
  expect(render('v2')).toContain('成片就是现在这一版');
  expect(saved.contentVersionId).toBe('v1');
});
