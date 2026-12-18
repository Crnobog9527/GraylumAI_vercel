/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */

import { ANALYTICS_CONFIG } from './config';
import { readGaCheckoutIds, sendGaEvent, type GaCheckoutIds } from './ga';
import { trackA7s } from './a7s';

/**
 * The browser key events (ANALYTICS plan §3.1). Parameters are limited to the ones listed in the plan: never
 * an email, a name, a user or order ID. Each call is a no-op unless GA is configured, the consent module allows
 * statistics right now and the current page is reportable. Purchase success is reported by the server instead.
 * ANALYTICS-A7S: each key event also goes to A7s under its approved name (Owner 2026-12-14), on its own consent check.
 */
const SIGNUP_KEY = 'graylum.analytics.signup';
const A7S_SIGNUP_KEY = 'graylum.analytics.a7s-signup';
const SIGNUP_WINDOW_MS = 30 * 60 * 1000;

export type SignUpUser = {
  created_at?: string | null;
  email_confirmed_at?: string | null;
  /** PHONE-OTP: a phone account completes sign-up when Supabase confirms its number. */
  phone_confirmed_at?: string | null;
  app_metadata?: { provider?: unknown } | null;
};

/** `sign_up`'s method: google, phone (PHONE-OTP, Owner 2026-11-07) or email. */
export function signUpMethod(user: SignUpUser): 'google' | 'phone' | 'email' {
  const provider = user.app_metadata?.provider;
  return provider === 'google' ? 'google' : provider === 'phone' ? 'phone' : 'email';
}

/** Sign-up completed in the last 30 minutes: email or phone verified, or the first Google sign-in. */
export function isFreshSignUp(user: SignUpUser | null | undefined, verified: boolean, now = Date.now()): boolean {
  if (!user || !verified || !user.created_at) return false;
  const method = signUpMethod(user);
  const completedAt = method === 'google' ? user.created_at : method === 'phone' ? user.phone_confirmed_at : user.email_confirmed_at;
  const completed = Date.parse(completedAt ?? '');
  return Number.isFinite(completed) && now - completed <= SIGNUP_WINDOW_MS && completed - now <= 60_000;
}

/** `sign_up` once, within 30 minutes of completing sign-up: email verified, or the first Google sign-in. */
export function reportSignUpIfNew(user: SignUpUser | null | undefined, verified: boolean, now = Date.now()): boolean {
  if (!user || !isFreshSignUp(user, verified, now)) return false;
  const createdAt = user.created_at!;
  const method = signUpMethod(user);
  // Only the account's creation time is kept, to skip a repeat on the next page; written after consent only.
  try {
    if (window.localStorage.getItem(SIGNUP_KEY) === createdAt) return false;
  } catch {
    return false;
  }
  if (!sendGaEvent(ANALYTICS_CONFIG.gaMeasurementId, 'sign_up', { method })) return false;
  try {
    window.localStorage.setItem(SIGNUP_KEY, createdAt);
  } catch {
    // Storage unavailable: a later page may send it again; statistics only.
  }
  return true;
}

/** A7s `signup_completed` once per account in this browser, within 30 minutes of completing sign-up (statistics consent). */
export function reportA7sSignUpIfNew(user: SignUpUser | null | undefined, verified: boolean, now = Date.now()): boolean {
  if (!user || !isFreshSignUp(user, verified, now)) return false;
  const createdAt = user.created_at!;
  try {
    if (window.localStorage.getItem(A7S_SIGNUP_KEY) === createdAt) return false;
    trackA7s('signup_completed', { method: signUpMethod(user) });
    window.localStorage.setItem(A7S_SIGNUP_KEY, createdAt);
    return true;
  } catch {
    return false;
  }
}

/** The user confirmed the last positioning step, completing a new positioning. */
export function reportPositioningComplete(): boolean {
  trackA7s('positioning_completed');
  return sendGaEvent(ANALYTICS_CONFIG.gaMeasurementId, 'positioning_complete');
}

/** A paywall was shown to the user (opened once per display). `scene` names which paywall; no user or order ID. */
export function reportPaywallView(scene: 'report' | 'compare' | 'jury' | 'coach' | 'data'): boolean {
  trackA7s('paywall_viewed', { scene });
  return sendGaEvent(ANALYTICS_CONFIG.gaMeasurementId, 'paywall_view', { scene });
}

/** A Stripe checkout session was created and the user is about to be sent to it (plan §3.1: currency, value and
 * the catalog item ID only; the value is the order's pre-tax amount from the server). */
export function reportBeginCheckout(itemId: string, value: number | null): boolean {
  trackA7s('checkout_started', { item: itemId });
  return sendGaEvent(ANALYTICS_CONFIG.gaMeasurementId, 'begin_checkout', {
    currency: 'USD', ...(value === null ? {} : { value }), items: [{ item_id: itemId }],
  });
}

/** GA ids to send with a checkout request (consent only); the server reports the purchase after delivery. */
export function checkoutAnalyticsIds(): Promise<GaCheckoutIds | null> {
  return readGaCheckoutIds(ANALYTICS_CONFIG.gaMeasurementId).catch(() => null);
}

