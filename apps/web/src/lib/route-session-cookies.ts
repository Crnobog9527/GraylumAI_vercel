/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { serializeCookieHeader, type CookieMethodsServer } from '@supabase/ssr';
import type { NextRequest } from 'next/server';

/** A route that owns getUser also owns delivery of any session rotation, including on an error response. */
export async function withRouteSessionCookies(request: NextRequest, load: (cookies: CookieMethodsServer) => Promise<Response>) {
  const writes: string[] = [];
  const sessionHeaders = new Headers();
  const response = await load({
    getAll: () => request.cookies.getAll(),
    setAll(cookies, headers) {
      for (const { name, value, options } of cookies) {
        request.cookies.set(name, value);
        writes.push(serializeCookieHeader(name, value, options));
      }
      for (const [key, value] of Object.entries(headers)) sessionHeaders.set(key, value);
    },
  });
  for (const cookie of writes) response.headers.append('Set-Cookie', cookie);
  sessionHeaders.forEach((value, key) => response.headers.set(key, value));
  if (writes.length && !sessionHeaders.has('Cache-Control')) response.headers.set('Cache-Control', 'private, no-store');
  return response;
}
