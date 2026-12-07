"use client";

import type { StepId } from "@/components/onboarding-v2/resumeStep";
import { useCallback, useEffect, useRef } from "react";

/** History state key: how many onboarding entries sit below this one. */
const DEPTH_KEY = "scooliOnboardingDepth";

function entryDepth(state: unknown): number {
  const depth = (state as Record<string, unknown> | null)?.[DEPTH_KEY];
  return typeof depth === "number" ? depth : 0;
}

interface StepHistoryOptions {
  step: StepId;
  direction: 1 | -1;
  canGoBack: boolean;
  /** Hidden behind another route or the upgrade modal: the phone's Back is not ours then. */
  suspended: boolean;
  back: () => void;
}

/**
 * Gives each wizard step a history entry (same URL), so the phone's Back gesture goes back one
 * step instead of leaving the flow. Leaving the flow reloads the page through the sign-up entries,
 * shows the bootstrap loader again and lands back on the resume step.
 * Returns the handler for the footer's Back button, which keeps the history in sync.
 */
export function useStepHistory({ step, direction, canGoBack, suspended, back }: StepHistoryOptions) {
  const baseDepth = useRef<number | null>(null);
  const depth = useRef(0);
  const shownStep = useRef<StepId | null>(null);
  const latest = useRef({ canGoBack, suspended, back });
  latest.current = { canGoBack, suspended, back };

  // One entry per step reached going forward, and one at mount when the first step has a Back.
  useEffect(() => {
    const mounting = shownStep.current === null;
    if (shownStep.current === step) return;
    shownStep.current = step;
    if (mounting) {
      // A reload keeps the entry's state: count from there.
      depth.current = entryDepth(window.history.state);
      baseDepth.current = depth.current;
    }
    if (mounting ? !canGoBack : direction !== 1) return;
    depth.current += 1;
    window.history.pushState({ ...window.history.state, [DEPTH_KEY]: depth.current }, "");
  }, [step, direction, canGoBack]);

  useEffect(() => {
    const onPopState = (event: PopStateEvent) => {
      const target = entryDepth(event.state);
      const wentBack = target < depth.current;
      depth.current = target;
      const { canGoBack: allowed, suspended: hidden, back: goBack } = latest.current;
      if (wentBack && allowed && !hidden) goBack();
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  return useCallback(() => {
    // Also pop our own entry. The depth moves first, so its popstate does not go back again.
    if (baseDepth.current !== null && depth.current > baseDepth.current) {
      depth.current -= 1;
      window.history.back();
    }
    latest.current.back();
  }, []);
}
