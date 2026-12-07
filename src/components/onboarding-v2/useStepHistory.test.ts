// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import type { StepId } from "@/components/onboarding-v2/resumeStep";
import { useStepHistory } from "@/components/onboarding-v2/useStepHistory";

interface Props {
  step: StepId;
  direction: 1 | -1;
  canGoBack: boolean;
  suspended?: boolean;
  back: () => void;
}

let root: Root | null = null;
const depth = () => (window.history.state as { scooliOnboardingDepth?: number } | null)?.scooliOnboardingDepth ?? 0;
let goBack: () => void = () => undefined;

function Harness({ suspended = false, ...props }: Props) {
  goBack = useStepHistory({ ...props, suspended });
  return null;
}

function render(props: Props) {
  act(() => root!.render(createElement(Harness, props)));
}

/** jsdom fires popstate asynchronously after history.back(). */
async function popState() {
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
}

beforeEach(() => {
  window.history.replaceState(null, "", "/dashboard");
  root = createRoot(document.createElement("div"));
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
});

describe("useStepHistory", () => {
  it("adds one entry per step reached going forward, on the same URL", () => {
    render({ step: 1, direction: 1, canGoBack: false, back: vi.fn() });
    expect(depth()).toBe(0);
    render({ step: 2, direction: 1, canGoBack: true, back: vi.fn() });
    render({ step: 3, direction: 1, canGoBack: true, back: vi.fn() });
    expect(depth()).toBe(2);
    expect(window.location.pathname).toBe("/dashboard");
  });

  it("moves the flow back one step on the phone's Back", async () => {
    const back = vi.fn();
    render({ step: 2, direction: 1, canGoBack: false, back });
    render({ step: 3, direction: 1, canGoBack: true, back });
    window.history.back();
    await popState();
    expect(back).toHaveBeenCalledTimes(1);
  });

  it("adds an entry at mount when the resume step has a Back", async () => {
    const back = vi.fn();
    render({ step: 3, direction: 1, canGoBack: true, back });
    expect(depth()).toBe(1);
    window.history.back();
    await popState();
    expect(back).toHaveBeenCalledTimes(1);
  });

  it("keeps the footer Back and the history in step", async () => {
    const back = vi.fn();
    render({ step: 2, direction: 1, canGoBack: false, back });
    render({ step: 3, direction: 1, canGoBack: true, back });
    act(() => goBack());
    await popState();
    expect(back).toHaveBeenCalledTimes(1);
    expect(depth()).toBe(0);
  });

  it("does not move the flow while it is hidden or has no Back", async () => {
    const back = vi.fn();
    render({ step: 2, direction: 1, canGoBack: false, back });
    render({ step: 3, direction: 1, canGoBack: true, suspended: true, back });
    window.history.back();
    await popState();
    expect(back).not.toHaveBeenCalled();
  });
});
