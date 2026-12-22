/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import { loadOpeningGrantDigests } from '../accountErasure/openingGrantIdentity';
import { paymentMethodSchema } from './methodRouting';
import { admissionError } from './methodPurchaseError';

const methodPurchaseShape = {
  itemType: z.enum(['membership_plan', 'credit_package']),
  itemId: z.string().uuid(),
  billingCycle: z.enum(['monthly', 'yearly', 'one_time']),
  method: paymentMethodSchema,
  offer: z.enum(['standard', 'gold_first30', 'founder', 'founder_renewal']),
  routingVersion: z.number().int().positive(),
  acceptedTerms: z.literal(true),
  termsVersion: z.string().regex(/^[A-Za-z0-9_.:-]{1,80}$/).optional(),
  transition: z.enum(['upgrade', 'founder_renewal', 'wallet_renewal']).optional(),
  priorSubscriptionId: z.uuid().optional(),
};
const transitionPaired = (value: { transition?: unknown; priorSubscriptionId?: unknown }) =>
  Boolean(value.transition) === Boolean(value.priorSubscriptionId);

export const methodPurchaseInputSchema = z.object(methodPurchaseShape).strict()
  .refine(transitionPaired, 'Transition requires original subscription');

/** The checkout request: the purchase plus the browser's optional GA ids (ANALYTICS §3.1). The ids are checked
 * separately and dropped when malformed, never refusing the purchase; they never reach the purchase itself. */
export const methodCheckoutInputSchema = z.object({ ...methodPurchaseShape,
  stripeTestClockCustomerId: z.string().regex(/^cus_[A-Za-z0-9]{6,128}$/).optional(),
  waffoBilling: z.enum(['recurring','once']).optional(),
  analytics: z.unknown().optional(),
  // ANALYTICS-A7S: the browser's A7s visitor id, checked and dropped when malformed (never refuses the purchase).
  a7sVisitor: z.unknown().optional() }).strict()
  .refine(transitionPaired, 'Transition requires original subscription');

/** Server-only preparation, no provider dispatch. PR-2 supplies the authenticated route and
 * authoritative published terms version; caller input cannot set prices or provider scope. */
export async function prepareMethodPurchase(input: {
  admin: SupabaseClient; userId: string; purchase: z.infer<typeof methodPurchaseInputSchema>;
  waffoPrimary?: boolean; merchantNamespace: string; paymentMode: 'test' | 'live'; termsVersion: string;
}) {
  const purchase = methodPurchaseInputSchema.parse(input.purchase);
  // The mode is the server Stripe scope's (R7): admission accepts live for Stripe only (0296); Waffo passes 'test'.
  if (input.paymentMode !== 'test' && input.paymentMode !== 'live') throw new Error('PAY_WAFFO_LIVE_DISABLED');
  if (!/^[A-Za-z0-9_.:-]{1,80}$/.test(input.termsVersion)) throw new Error('PAY_WAFFO_TERMS_UNAVAILABLE');
  const digests = await loadOpeningGrantDigests(input.admin, input.userId);
  const args = {
    p_user: input.userId, p_item_type: purchase.itemType, p_item: purchase.itemId,
    p_cycle: purchase.billingCycle, p_method: purchase.method, p_offer: purchase.offer,
    p_merchant: input.merchantNamespace, p_mode: input.paymentMode,
    p_version: purchase.routingVersion, p_terms: input.termsVersion, p_digests: digests,
  };
  const result = input.waffoPrimary
    ? await input.admin.rpc('pay_waffo_purchase_v2', { ...args, p_primary: true,
      p_transition: purchase.transition ?? null, p_prior: purchase.priorSubscriptionId ?? null })
    : purchase.transition
    ? await input.admin.rpc('pay_waffo_create_transition', { p_user: args.p_user, p_item: args.p_item,
      p_cycle: args.p_cycle, p_method: args.p_method, p_offer: args.p_offer, p_merchant: args.p_merchant,
      p_version: args.p_version, p_terms: args.p_terms, p_digests: args.p_digests,
      p_transition: purchase.transition, p_prior: purchase.priorSubscriptionId, p_mode: args.p_mode })
    : await input.admin.rpc('pay_waffo_create_purchase', args);
  // Keep the database's own refusal code so expected business answers are not reported as outages.
  if (result.error) throw admissionError(result.error.message, result.error);
  if (!result.data?.id || result.data.user_id !== input.userId) throw new Error('PAY_WAFFO_PURCHASE_UNAVAILABLE');
  return result.data;
}
