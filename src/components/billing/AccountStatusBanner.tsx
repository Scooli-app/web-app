"use client";

import { AccountPrintLock } from "@/components/billing/AccountPrintLock";
import { TrialActivateButton } from "@/components/billing/TrialActivateButton";
import { TrialOfferText } from "@/components/billing/TrialOfferText";
import { Button } from "@/components/ui/button";
import { useAccountAccess } from "@/hooks/useAccountAccess";
import { invalidatePlanLimits } from "@/hooks/usePlanLimits";
import { Routes } from "@/shared/types";
import { TRIAL_ENDING_SOON_DAYS } from "@/shared/types/plan-limits";
import { selectHasEffectivePro } from "@/store/entitlements/selectors";
import { useAppSelector } from "@/store/hooks";
import { cn } from "@/shared/utils/utils";
import { Clock, Lock, Sparkles } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import posthog from "posthog-js";
import { useEffect, type ReactNode } from "react";

const UPGRADE_CLASS =
  "shrink-0 bg-gradient-to-r from-amber-500 to-orange-600 text-white hover:from-amber-600 hover:to-orange-700";

function isTrialEndingSoon(daysLeft: number | null): daysLeft is number {
  return daysLeft !== null && daysLeft <= TRIAL_ENDING_SOON_DAYS;
}

/**
 * Days left of the trial as a small pill in the header ("60 dias"), linking to the plans; the full
 * sentence is its tooltip and accessible name. Only before the last days: then the prominent
 * banner below takes over.
 */
export function TrialDaysChip() {
  const t = useTranslations("billing.banner");
  const { status, trialDaysLeft } = useAccountAccess();
  if (status !== "TRIAL" || isTrialEndingSoon(trialDaysLeft)) return null;

  const full = trialDaysLeft !== null ? t("trialDiscreet", { days: trialDaysLeft }) : t("trialActive");
  return (
    <Link
      href={Routes.CHECKOUT}
      title={full}
      aria-label={`${full}. ${t("seePlans")}`}
      onClick={() => posthog.capture("trial_banner_upgrade_clicked", { source: "trial_chip" })}
      className="flex h-9 shrink-0 items-center gap-1.5 rounded-full border border-primary/10 bg-primary/5 px-3 text-sm font-medium text-primary transition-colors hover:bg-primary/10"
    >
      <Sparkles className="h-4 w-4" aria-hidden />
      <span>{trialDaysLeft !== null ? t("trialChip", { days: trialDaysLeft }) : t("trialChipActive")}</span>
    </Link>
  );
}

/**
 * The account's Pro-trial state at the top of the workspace (ENG-320/321): the prominent notice in
 * the last days of the trial (earlier, only {@link TrialDaysChip} in the header), the persistent
 * read-only notice while locked, and the in-app activation offer for eligible free users. Renders
 * nothing for Pro and plain free users.
 */
export function AccountStatusBanner({ className }: { className?: string }) {
  const t = useTranslations("billing.banner");
  const access = useAccountAccess();
  const { status, isLocked, lockReason, canStartTrial, trialDaysLeft, trialOffer } = access;
  const hasEffectivePro = useAppSelector(selectHasEffectivePro);

  // The entitlement became Pro (checkout finished, a school seat) while the limits still say
  // LOCKED: re-read them so the lock lifts without a reload.
  useEffect(() => {
    if (isLocked && hasEffectivePro) invalidatePlanLimits();
  }, [isLocked, hasEffectivePro]);

  const upgradeLink = (label: string, source: string, cls = UPGRADE_CLASS) => (
    <Button asChild size="sm" className={cls}>
      <Link href={Routes.CHECKOUT} onClick={() => posthog.capture("trial_banner_upgrade_clicked", { source, trial_offer: trialOffer !== null })}>
        {label}
      </Link>
    </Button>
  );

  let banner: ReactNode = null;

  if (isLocked) {
    banner = (
      <div
        role="status"
        className="flex flex-col gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-amber-950 sm:flex-row sm:items-center sm:justify-between sm:gap-3 sm:py-3 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-100"
      >
        <div className="flex min-w-0 items-start gap-3">
          <Lock className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
          <div className="min-w-0">
            <p className="text-sm font-semibold">{t("lockedTitle")}</p>
            {/* Phones get title + button only (the reason stays for screen readers): the full notice, shown on every page, took a quarter of the editor. */}
            <p className="sr-only text-sm text-amber-900/80 sm:not-sr-only dark:text-amber-200/80">
              {t(`lockedReason.${lockReason ?? "unknown"}`)}
            </p>
            {trialOffer && (
              <p className="mt-0.5 text-sm font-medium">
                <TrialOfferText offer={trialOffer} />
              </p>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 sm:justify-end">
          {canStartTrial && <TrialActivateButton source="locked_banner" />}
          {upgradeLink(t("upgradeCta"), "locked_banner", canStartTrial ? "shrink-0" : UPGRADE_CLASS)}
        </div>
      </div>
    );
  } else if (status === "TRIAL" && isTrialEndingSoon(trialDaysLeft)) {
    // Earlier in the trial there's no banner: the header shows TrialDaysChip instead.
    banner = (
      <div
        role="status"
        className="flex flex-col gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-amber-950 sm:flex-row sm:items-center sm:justify-between dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-100"
      >
        <div className="flex min-w-0 items-start gap-3">
          <Clock className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
          <div className="min-w-0">
            <p className="text-sm font-semibold">{t("trialEndingTitle", { days: trialDaysLeft })}</p>
            <p className="text-sm text-amber-900/80 dark:text-amber-200/80">{t("trialEndingDescription")}</p>
          </div>
        </div>
        {upgradeLink(t("upgradeCta"), "trial_ending")}
      </div>
    );
  } else if (canStartTrial && status !== "PRO") {
    banner = (
      <div
        role="status"
        className="flex flex-col gap-3 rounded-xl border border-primary/30 bg-primary/5 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
      >
        <div className="flex min-w-0 items-start gap-3">
          <Sparkles className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden />
          <div className="min-w-0">
            <p className="text-sm font-semibold text-foreground">{t("offerTitle")}</p>
            <p className="text-sm text-muted-foreground">{t("offerDescription")}</p>
          </div>
        </div>
        <TrialActivateButton source="offer_banner" />
      </div>
    );
  }

  return (
    <>
      <AccountPrintLock locked={isLocked} />
      {banner && (
        <section aria-label={t("regionLabel")} className={cn("w-full", className)}>
          {banner}
        </section>
      )}
    </>
  );
}
