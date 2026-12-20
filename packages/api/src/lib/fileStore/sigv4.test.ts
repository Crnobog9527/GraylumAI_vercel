/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it } from 'vitest';
import { presignUrl, signRequest } from './sigv4';

// The published examples of the AWS S3 documentation ("Signature Calculations for the Authorization Header" and
// "Authenticating Requests: Using Query Parameters"). Their credentials are AWS's documentation placeholders.
const creds = { accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', region: 'us-east-1' };
const now = new Date('2013-05-24T00:00:00Z');
const signatureOf = (authorization: string) => /Signature=([0-9a-f]{64})$/.exec(authorization)?.[1];

describe('SigV4 against the AWS documentation examples', () => {
  it('GET object with a range header', () => {
    const headers = signRequest({ creds, method: 'GET', url: new URL('https://examplebucket.s3.amazonaws.com/test.txt'),
      headers: { range: 'bytes=0-9' }, now });
    expect(headers.authorization).toContain('SignedHeaders=host;range;x-amz-content-sha256;x-amz-date');
    expect(signatureOf(headers.authorization!)).toBe('f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
    expect(headers.host).toBeUndefined();
  });

  it('PUT object with a body and a key that needs encoding', () => {
    const headers = signRequest({ creds, method: 'PUT', url: new URL('https://examplebucket.s3.amazonaws.com/test$file.text'),
      headers: { date: 'Fri, 24 May 2013 00:00:00 GMT', 'x-amz-storage-class': 'REDUCED_REDUNDANCY' },
      body: new TextEncoder().encode('Welcome to Amazon S3.'), now });
    expect(signatureOf(headers.authorization!)).toBe('98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd');
  });

  it('GET bucket lifecycle (a query parameter without a value)', () => {
    const headers = signRequest({ creds, method: 'GET', url: new URL('https://examplebucket.s3.amazonaws.com/?lifecycle='), now });
    expect(signatureOf(headers.authorization!)).toBe('fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543');
  });

  it('presigned GET', () => {
    const url = new URL(presignUrl({ creds, method: 'GET', url: new URL('https://examplebucket.s3.amazonaws.com/test.txt'),
      expiresSeconds: 86400, now }));
    expect(url.searchParams.get('X-Amz-Signature')).toBe('aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404');
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('host');
  });

  it('refuses an expiry S3 does not accept', () => {
    for (const expiresSeconds of [0, 604_801, 1.5]) {
      expect(() => presignUrl({ creds, method: 'GET', url: new URL('https://x.example/a'), expiresSeconds, now })).toThrow();
    }
  });
});
