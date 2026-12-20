/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { NextResponse, type NextRequest } from 'next/server';
import { AVATAR_REDIRECT_CACHE_SECONDS, avatarSignedUrl } from '@repo/api/src/services/profileAvatar/storage';

export const runtime = 'nodejs';
const NO_STORE = { 'Cache-Control': 'no-store' };

/** PROFILE-AVATAR on R2 (STORAGE-R2, Owner 2026-12-20): profiles.avatar_url is `/api/avatars/<profile>/<uuid>.<ext>`. An avatar
 * is public, as the old public bucket was: no sign-in, a redirect to an R2 URL signed for an hour, cached for ten minutes,
 * so a replaced or erased avatar stops being served within the hour. Only names the service writes are signed. */
export async function GET(_request: NextRequest, context: { params: Promise<{ path: string[] }> }) {
  const { path } = await context.params;
  const signed = await avatarSignedUrl(path.join('/')).catch(() => null);
  if (!signed) return new NextResponse(null, { status: 404, headers: NO_STORE });
  return new NextResponse(null, { status: 302, headers: { Location: signed,
    'Cache-Control': `public, max-age=${AVATAR_REDIRECT_CACHE_SECONDS}`, 'Referrer-Policy': 'no-referrer' } });
}
