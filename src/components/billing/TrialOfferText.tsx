"use client";

import type { TrialOffer } from "@/shared/types/plan-limits";
import { useLocale, useTranslations } from "next-intl";

/** The post-trial discount in one sentence: what each plan gets and until when. */
export function TrialOfferText({ offer }: { offer: TrialOffer }) {
  const t = useTranslations("billing.trialOffer");
  const locale = useLocale();
  const plans =
    offer.monthlyPercent !== null && offer.annualPercent !== null
      ? "both"
      : offer.monthlyPercent !== null
        ? "monthly"
        : "annual";
  return (
    <>
      {t(plans, {
        monthly: offer.monthlyPercent ?? 0,
        annual: offer.annualPercent ?? 0,
        date: new Intl.DateTimeFormat(locale, { day: "numeric", month: "long" }).format(new Date(offer.expiresAt)),
      })}
    </>
  );
}
