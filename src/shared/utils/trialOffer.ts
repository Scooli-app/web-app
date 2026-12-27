import type { TrialOffer } from "@/shared/types/plan-limits";

/** The discount checkout applies to this plan, in percent, or null. Only the two regular Pro plans have one. */
export function trialOfferPercent(offer: TrialOffer | null, planCode: string): number | null {
  if (planCode === "pro_monthly") return offer?.monthlyPercent ?? null;
  if (planCode === "pro_annual") return offer?.annualPercent ?? null;
  return null;
}

/**
 * The first payment with the discount. Half a cent rounds up, so the page never shows less than
 * what Stripe charges.
 */
export function discountedCents(priceCents: number, percent: number): number {
  return Math.ceil((priceCents * (100 - percent)) / 100);
}
