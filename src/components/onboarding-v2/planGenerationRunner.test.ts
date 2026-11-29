import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("posthog-js", () => ({ default: { capture: vi.fn(), captureException: vi.fn() } }));
vi.mock("@/hooks/usePlanLimits", () => ({ invalidatePlanLimits: vi.fn() }));
vi.mock("@/i18n/clientLocale", () => ({ resolveEffectiveContentLanguage: () => "pt-PT" }));
vi.mock("@/components/onboarding-v2/planGenerationMarker", () => ({
  claimLease: () => true,
  clearMarker: vi.fn(),
  releaseLease: vi.fn(),
  readMarker: () => null,
  markerKey: () => "marker",
}));
vi.mock("@/services/api/me.service", () => ({
  meService: { getWindow: vi.fn(), getWeek: vi.fn() },
}));
vi.mock("@/services/api/timetable.service", () => ({
  generateTopics: vi.fn(),
  listLessons: vi.fn(),
  generateWeek: vi.fn(),
  generateLesson: vi.fn(),
  listTimetables: vi.fn(),
}));

import posthog from "posthog-js";
import { startPlanGeneration, TOPICS_WAIT } from "@/components/onboarding-v2/planGenerationRunner";
import { ApiRequestError } from "@/services/api/client";
import { meService } from "@/services/api/me.service";
import { generateTopics, generateWeek, listLessons } from "@/services/api/timetable.service";

const lesson = (id: string, slotDate: string) => ({
  id,
  slotDate,
  slotType: "LESSON",
  status: "pending",
  topicTitle: "Frações",
});

describe("onboarding plan generation", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // Thursday: the old calendar-week rule left only Friday's lesson.
    vi.setSystemTime(new Date(2026, 10, 5, 18, 0));
    vi.mocked(generateTopics).mockResolvedValue({ updated: 20 } as never);
    vi.mocked(listLessons).mockResolvedValue([]);
    vi.mocked(generateWeek).mockResolvedValue(undefined);
    vi.mocked(meService.getWindow).mockResolvedValue({
      classes: [{ timetableId: "t1", lessons: [lesson("fri", "2026-11-06"), lesson("mon", "2026-11-09")] }],
    } as never);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("prepares the next 7 days from today, not the calendar week", async () => {
    startPlanGeneration(
      {
        dispatch: vi.fn() as never,
        getState: () => ({ ui: { contentLanguage: null, interfaceLocale: "pt-PT" } }) as never,
        getToken: async () => "token",
        userId: "user",
      },
      "t1",
    );

    await vi.waitFor(() => expect(generateWeek).toHaveBeenCalled());
    expect(meService.getWindow).toHaveBeenCalledWith("2026-11-05");
    expect(meService.getWeek).not.toHaveBeenCalled();
    expect(vi.mocked(generateWeek).mock.calls[0].slice(0, 2)).toEqual(["t1", "2026-11-05"]);
  });
});

describe("plan generation failures", () => {
  const context = () => ({
    dispatch: vi.fn() as never,
    getState: () => ({ ui: { contentLanguage: null, interfaceLocale: "pt-PT" } }) as never,
    getToken: async () => "token",
    userId: "user",
  });
  const failedEvents = () =>
    vi.mocked(posthog.capture).mock.calls.filter(([event]) => event === "plan_generation_failed");

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 5, 18, 0));
    TOPICS_WAIT.totalMs = 50;
    TOPICS_WAIT.everyMs = 1;
    vi.mocked(generateWeek).mockResolvedValue(undefined);
    vi.mocked(meService.getWindow).mockResolvedValue({ classes: [] } as never);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("waits for the topics when the request lost its connection, instead of failing a run the server finishes", async () => {
    vi.mocked(generateTopics).mockRejectedValue(new ApiRequestError("network", 0, null));
    vi.mocked(listLessons)
      .mockResolvedValueOnce([{ ...lesson("fri", "2026-11-06"), topicTitle: null }] as never)
      .mockResolvedValue([lesson("fri", "2026-11-06"), lesson("mon", "2026-11-09")] as never);

    startPlanGeneration(context(), "t2");

    await vi.waitFor(() =>
      expect(posthog.capture).toHaveBeenCalledWith(
        "plan_generation_completed",
        expect.objectContaining({ stage: "topics", topics_count: 2, recovered_after_disconnect: 1 }),
      ),
    );
    expect(failedEvents()).toHaveLength(0);
    await vi.waitFor(() => expect(meService.getWindow).toHaveBeenCalled());
  });

  it("says why the topics failed when the server answered with an error", async () => {
    vi.mocked(generateTopics).mockRejectedValue(new ApiRequestError("boom", 500, "internal_error"));
    vi.mocked(listLessons).mockResolvedValue([]);

    startPlanGeneration(context(), "t3");

    await vi.waitFor(() => expect(failedEvents()).toHaveLength(1));
    expect(failedEvents()[0][1]).toMatchObject({
      stage: "topics",
      error_type: "server_error",
      error_message: "ApiRequestError 500 internal_error",
    });
    // A server error is not a lost connection: nothing to wait for.
    expect(listLessons).not.toHaveBeenCalled();
  });

  it("says why the week failed when a lesson failed on the server", async () => {
    vi.mocked(generateTopics).mockResolvedValue({ updated: 2 } as never);
    vi.mocked(listLessons).mockResolvedValue([]);
    vi.mocked(meService.getWindow).mockResolvedValue({
      classes: [{ timetableId: "t4", lessons: [lesson("fri", "2026-11-06")] }],
    } as never);
    vi.mocked(generateWeek).mockImplementation(async (_id, _week, callbacks) => {
      callbacks.onSlotError?.("fri");
    });

    startPlanGeneration(context(), "t4");

    await vi.waitFor(() => expect(failedEvents()).toHaveLength(1));
    expect(failedEvents()[0][1]).toMatchObject({
      stage: "week",
      error_type: "lesson_failed",
      error_message: "1 lesson(s) failed",
    });
  });
});
