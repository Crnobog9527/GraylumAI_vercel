/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it } from 'vitest';
import { prepareChatImages, restoredImages } from './composer-image';
import { CHAT_MAX_IMAGES, type ChatImage } from '@/lib/chat-image';

const file = (name: string) => new File([new Uint8Array([1])], name, { type: 'image/png' });
function harness() {
  const attached: ChatImage[] = [], refused: string[] = [];
  let pending = 0;
  const waiting = new Map<string, (image: ChatImage) => void>();
  const deps = {
    held: () => attached.length + pending,
    pending: (change: 1 | -1) => { pending += change; },
    attach: (image: ChatImage) => { attached.push(image); },
    refuse: (message: string) => { refused.push(message); },
    make: (f: File) => new Promise<ChatImage>(done => waiting.set(f.name, done)),
  };
  const finish = async (name: string) => { waiting.get(name)!({ id: name, name, url: 'data:image/jpeg;base64,AA==' }); await new Promise(r => setTimeout(r, 0)); };
  return { deps, attached, refused, finish, pending: () => pending };
}

// Review on #1702: a drop while a paste is still being prepared must keep sending blocked until both are done.
it('keeps sending blocked until every overlapping add has finished', async () => {
  const h = harness();
  const paste = prepareChatImages([file('pasted')], h.deps), drop = prepareChatImages([file('dropped')], h.deps);
  expect(h.pending()).toBe(2);
  await h.finish('dropped');
  expect(h.pending(), 'one image is still being prepared').toBe(1);
  await h.finish('pasted');
  await Promise.all([paste, drop]);
  expect(h.pending()).toBe(0);
  expect(h.attached.map(image => image.name).sort()).toEqual(['dropped', 'pasted']);
});

it('counts images still being prepared against the ten-image limit, and ignores files that are not images', async () => {
  expect(CHAT_MAX_IMAGES, 'Owner 2026-12-14: up to ten images a message').toBe(10);
  const h = harness();
  const names = Array.from({ length: 12 }, (_, index) => 'i' + index);
  const first = prepareChatImages(names.slice(0, 7).map(file), h.deps);
  const second = prepareChatImages([...names.slice(7).map(file), new File(['x'], 'notes.txt', { type: 'text/plain' })], h.deps);
  expect(h.pending()).toBe(10);
  expect(h.refused).toEqual(['一条消息最多附 10 张图片，多出的没有加入。']);
  for (const name of names.slice(0, 10)) await h.finish(name);
  await Promise.all([first, second]);
  expect(h.attached).toHaveLength(10);
  expect(h.pending()).toBe(0);
});

// Review on #1702: a refused send gives its images back without dropping those added while it was being sent.
it('gives a refused message its images back ahead of those added meanwhile, at most ten', () => {
  const image = (id: string) => ({ id, name: id, url: 'data:image/jpeg;base64,AA==' });
  const ids = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => image(prefix + index));
  expect(restoredImages([image('a'), image('b')], [image('new')])).toEqual({ images: [image('a'), image('b'), image('new')], dropped: 0 });
  expect(restoredImages(ids('sent', 8), ids('new', 3)))
    .toEqual({ images: [...ids('sent', 8), image('new0'), image('new1')], dropped: 1 });
  expect(restoredImages([], [image('new')])).toEqual({ images: [image('new')], dropped: 0 });
});
