/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it } from 'vitest';
import { isSignedStorageUrl } from './signed-url';

const host = 'https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com';
const sig = `X-Amz-Signature=${'a'.repeat(64)}`;
const read = `${host}/graylum-staging-files/library-documents/u/d/original?X-Amz-SignedHeaders=host&${sig}`;
const upload = `${host}/graylum-staging-files/library-documents/u/d/original?X-Amz-SignedHeaders=host%3Bif-none-match&${sig}`;
it('accepts only presigned R2 URLs of a library file', () => {
  expect(isSignedStorageUrl(read, 'read')).toBe(true);
  expect(isSignedStorageUrl(upload, 'upload')).toBe(true);
  expect(isSignedStorageUrl(upload, 'read')).toBe(false);
  expect(isSignedStorageUrl(read, 'upload')).toBe(false);
  expect(isSignedStorageUrl(read.replace('library-documents', 'chat-photos'), 'read')).toBe(false);
  expect(isSignedStorageUrl(read.replace(host, 'https://evil.example'), 'read')).toBe(false);
  expect(isSignedStorageUrl(read.replace(host, 'https://x.r2.cloudflarestorage.com.evil.example'), 'read')).toBe(false);
  expect(isSignedStorageUrl(read.replace('https:', 'http:'), 'read')).toBe(false);
  expect(isSignedStorageUrl(read.replace(sig, 'X-Amz-Signature=short'), 'read')).toBe(false);
  expect(isSignedStorageUrl(read + '#x', 'read')).toBe(false);
  expect(isSignedStorageUrl('javascript:alert(1)', 'read')).toBe(false);
  expect(isSignedStorageUrl(undefined, 'read')).toBe(false);
});
it('accepts a local stand-in only over localhost', () => {
  expect(isSignedStorageUrl(read.replace(host, 'http://127.0.0.1:9000'), 'read')).toBe(true);
  expect(isSignedStorageUrl(read.replace(host, 'http://10.0.0.1:9000'), 'read')).toBe(false);
});
