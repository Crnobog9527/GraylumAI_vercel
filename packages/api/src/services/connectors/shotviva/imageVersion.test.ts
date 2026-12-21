/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it } from 'vitest';
import { imageVersion } from './imageVersion';

describe('imageVersion: which file a job image is', () => {
  it('a fresh signature on the same file is the same version; an unlocked original (a new file) is a new one', () => {
    const marked = 'https://b.acc.r2.cloudflarestorage.com/works/1/marked.jpg';
    expect(imageVersion(`${marked}?X-Amz-Signature=aaa&X-Amz-Date=1`)).toBe(imageVersion(`${marked}?X-Amz-Signature=bbb&X-Amz-Date=2`));
    expect(imageVersion('https://b.acc.r2.cloudflarestorage.com/works/1/original.jpg')).not.toBe(imageVersion(marked));
    expect(imageVersion(marked)).toMatch(/^[0-9a-f]{12}$/);
  });

  it('carries nothing of the address itself, and an unreadable one still gives a version', () => {
    const version = imageVersion('https://b.acc.r2.cloudflarestorage.com/works/1/x.jpg?X-Amz-Signature=secret');
    expect(version).not.toContain('secret');
    expect(imageVersion('not a url')).toMatch(/^[0-9a-f]{12}$/);
  });
});
