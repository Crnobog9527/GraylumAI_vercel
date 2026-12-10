/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { CookieMethodsServer } from '@supabase/ssr';
import { withRouteSessionCookies } from '@/lib/route-session-cookies';
import { NextResponse, type NextRequest } from 'next/server';
import { fetchJobImage } from '@repo/api/src/services/connectors/shotviva/images';
import { shotvivaRouteContext } from '@/lib/shotviva-connect';
import { cardImage } from '@/lib/integrations/shotviva-card-image';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** INTEGRATION-SHOTVIVA: the image of the signed-in user's own Shotviva job, for the card under a reply. Through Graylum so the page's
 * CSP stays as it is and the signed address never reaches the browser; sized for the card (cardImage). Kept by this browser only
 * (private) and for ten minutes, not for good: since 2026-11-29 a free work's watermark-free original can be unlocked on Shotviva, and
 * the same job then returns the original. The card's address also carries the file's fingerprint (`v`, imageVersion), so a new file
 * shows at once; an unlocked file Shotviva keeps at the same path shows within ten minutes (the card's `r`, image-step-cards). */
const CARD_CACHE = 'private, max-age=600';
export async function GET(request: NextRequest) {
  return withRouteSessionCookies(request, cookies => readCard(request, cookies));
}

async function readCard(request: NextRequest, cookies: CookieMethodsServer) {
  const job = request.nextUrl.searchParams.get('job') ?? '';
  if (!UUID.test(job)) return new NextResponse(null, { status: 400 });
  try {
    const context = await shotvivaRouteContext(request, cookies);
    if (!context) return new NextResponse(null, { status: 503 });
    if (!context.profileId) return new NextResponse(null, { status: 401 });
    const image = await fetchJobImage({ admin: context.admin, baseUrl: context.baseUrl, profileId: context.profileId, jobId: job });
    if (!image.ok) return new NextResponse(null, { status: image.status, headers: { 'Cache-Control': 'no-store' } });
    const card = await cardImage(image.bytes, image.contentType);
    return new NextResponse(card.bytes as BodyInit, { status: 200, headers: { 'Content-Type': card.contentType,
      'Cache-Control': CARD_CACHE, 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': 'inline' } });
  } catch {
    return new NextResponse(null, { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }
}
