import {
  claimLease,
  clearMarker,
  markerKey,
  readMarker,
  releaseLease,
} from "@/components/onboarding-v2/planGenerationMarker";
import { toLocalIso } from "@/components/onboarding-v2/freeWeek";
import { invalidatePlanLimits } from "@/hooks/usePlanLimits";
import { resolveEffectiveContentLanguage } from "@/i18n/clientLocale";
import { AccountLockedError } from "@/services/api/client";
import {
  describeFailure,
  mayStillBeRunning,
  streamFailure,
  type PlanFailure,
} from "@/components/onboarding-v2/planFailure";
import { meService } from "@/services/api/me.service";
import {
  classifyWeek,
  nextLessonAfter,
  retryFailedLessons,
} from "@/components/onboarding-v2/weekWork";
import {
  generateLesson,
  generateTopics,
  generateWeek,
  listLessons,
  listTimetables,
} from "@/services/api/timetable.service";
import { Routes } from "@/shared/types";
import { isUpgradeReason } from "@/shared/types/plan-limits";
import { hasTopic } from "@/shared/utils/lessonTopic";
import {
  firstLessonHrefSet,
  lessonStatusChanged,
  planGenerationRefreshRequested,
  planGenerationStarted,
  planGenerationStoppedByLock,
  topicsLoaded,
  topicsStatusChanged,
  weekLessonsLoaded,
  weekStatusChanged,
  type WeekRow,
} from "@/store/planGeneration/planGenerationSlice";
import type { AppDispatch, RootState } from "@/store/store";
import { openUpgradeModalForReason, setUpgradeModalOpen } from "@/store/ui/uiSlice";
import posthog from "posthog-js";

export const TOPICS_SHOWN = 4;

export interface PlanGenerationRunnerContext {
  dispatch: AppDispatch;
  getState: () => RootState;
  getToken: () => Promise<string | null>;
  userId?: string | null;
}

/**
 * Module-level runner for the class plan generation (year topics, then the first
 * week's lessons). It deliberately lives outside React: the onboarding overlay that
 * starts it unmounts when the teacher finishes, but the promises and the SSE stream
 * keep going and keep dispatching to the redux store (`planGeneration` slice), which
 * the dashboard card and calendar pages subscribe to.
 */
let ctx: PlanGenerationRunnerContext | null = null;
const running = { topics: false, week: false };
let resumeAttempted = false;

function track(
  event: "plan_generation_started" | "plan_generation_completed" | "plan_generation_failed",
  stage: "topics" | "week",
  startedAt: number,
  extra: Record<string, number | string> = {},
) {
  posthog.capture(event, {
    stage,
    ...(event === "plan_generation_started" ? {} : { duration_ms: Date.now() - startedAt }),
    ...extra,
  });
}

function refresh(c: PlanGenerationRunnerContext) {
  c.dispatch(planGenerationRefreshRequested());
}

/**
 * Prepares the lessons of the 7 days from `weekStart` (today, at creation): a rolling window rather than the
 * calendar week, so a Thursday sign-up gets Friday, Monday and Wednesday instead of Friday alone.
 */
async function runWeek(c: PlanGenerationRunnerContext, id: string, weekStart: string) {
  if (running.week) return;
  running.week = true;
  const startedAt = Date.now();
  let lessonsReady = 0;
  track("plan_generation_started", "week", startedAt);
  const { dispatch } = c;
  const patch = (slotId: string, status: WeekRow["status"]) =>
    dispatch(lessonStatusChanged({ id: slotId, status }));
  dispatch(weekStatusChanged("loading"));
  try {
    const week = await meService.getWindow(weekStart);
    const klass = week.classes.find((k) => k.timetableId === id);
    const lessons = (klass?.lessons ?? [])
      .filter((l) => l.slotType !== "HOLIDAY" && l.status !== "skipped" && hasTopic(l))
      .sort((a, b) => a.slotDate.localeCompare(b.slotDate));
    if (lessons.length === 0) {
      // Nothing left this week (e.g. Thursday, after the class's last lesson): prepare the next one instead,
      // so the teacher always lands with a lesson ready.
      const next = nextLessonAfter(await listLessons(id), weekStart);
      clearMarker(c.userId);
      if (!next) {
        dispatch(weekStatusChanged("empty"));
        track("plan_generation_completed", "week", startedAt, { lessons_ready: 0 });
        return;
      }
      let ok = next.status === "completed";
      let nextFailure: PlanFailure | null = null;
      dispatch(
        weekLessonsLoaded([
          { id: next.id, slotDate: next.slotDate, title: next.topicTitle, status: ok ? "ready" : "pending" },
        ]),
      );
      dispatch(weekStatusChanged("generating"));
      if (!ok) {
        patch(next.id, "generating");
        // No limit handlers: a limit here isn't worth the upgrade modal mid-onboarding, the lesson just waits.
        await generateLesson(
          id,
          next.id,
          undefined,
          {
            onDocumentId: (documentId) =>
              dispatch(firstLessonHrefSet(`${Routes.LESSON_PLAN}/${documentId}`)),
            onDone: () => {
              ok = true;
            },
            onError: (error) => {
              nextFailure = streamFailure({ serverError: error });
            },
          },
          c.getToken,
        ).catch((err: unknown) => {
          nextFailure = describeFailure(err);
        });
      }
      patch(next.id, ok ? "ready" : "failed");
      if (ok) {
        lessonsReady = 1;
        refresh(c);
      }
      dispatch(weekStatusChanged(ok ? "done" : "failed"));
      track(ok ? "plan_generation_completed" : "plan_generation_failed", "week", startedAt, {
        lessons_ready: lessonsReady,
        next_lesson_fallback: 1,
        ...(ok ? {} : (nextFailure ?? streamFailure({ noDone: true }))),
      });
      return;
    }
    dispatch(
      weekLessonsLoaded(
        lessons.map((l) => ({
          id: l.id,
          slotDate: l.slotDate,
          title: l.topicTitle,
          status: l.status === "completed" ? "ready" : l.status === "failed" ? "failed" : "pending",
        })),
      ),
    );
    dispatch(weekStatusChanged("generating"));

    // generateWeek only picks pending lessons: ones that failed earlier (previous session,
    // or before a reload) are retried one by one below.
    const initial = classifyWeek(klass?.lessons ?? []);
    let problem = false;
    // Why the week failed, for plan_generation_failed: the first cause seen wins.
    let failure: PlanFailure | null = null;
    let slotsFailed = 0;
    let limitHit = false;
    // The read-only lock (ENG-321): the paywall is open; stop without a "failed" banner.
    let locked = false;
    if (initial.pendingIds.length > 0 || initial.failedIds.length === 0) {
      await generateWeek(
        id,
        weekStart,
        {
          onSlotStart: (slotId) => patch(slotId, "generating"),
          onSlotDone: (slotId) => {
            patch(slotId, "ready");
            lessonsReady += 1;
            refresh(c);
          },
          onSlotError: (slotId) => {
            problem = true;
            slotsFailed += 1;
            patch(slotId, "failed");
          },
          onFreeLimit: (code) => {
            problem = true;
            limitHit = true;
            failure ??= { error_type: "free_limit", error_message: short(code) };
            if (isUpgradeReason(code)) dispatch(openUpgradeModalForReason(code));
          },
          onQuotaExceeded: () => {
            problem = true;
            limitHit = true;
            failure ??= { error_type: "quota_exceeded", error_message: "quota_exceeded" };
            dispatch(setUpgradeModalOpen(true));
          },
          onAccountLocked: () => {
            limitHit = true;
            locked = true;
          },
          onError: (error) => {
            problem = true;
            failure ??= streamFailure({ serverError: error });
          },
        },
        c.getToken,
      );
    }
    if (initial.failedIds.length > 0 && !limitHit) {
      const retried = await retryFailedLessons(
        initial.failedIds,
        async (lessonId) => {
          let ok = false;
          patch(lessonId, "generating");
          await generateLesson(
            id,
            lessonId,
            undefined,
            {
              onDone: () => {
                ok = true;
              },
              onFreeLimit: (code) => {
                limitHit = true;
                if (isUpgradeReason(code)) dispatch(openUpgradeModalForReason(code));
              },
              onAccountLocked: () => {
                limitHit = true;
                locked = true;
              },
              onQuotaExceeded: () => {
                limitHit = true;
                dispatch(setUpgradeModalOpen(true));
              },
            },
            c.getToken,
          );
          patch(lessonId, ok ? "ready" : "failed");
          if (ok) {
            lessonsReady += 1;
            refresh(c);
          } else {
            slotsFailed += 1;
          }
          return ok;
        },
        { shouldStop: () => limitHit },
      );
      if (retried.problem) problem = true;
    }

    if (locked) {
      // The marker stays, so the plan resumes after the upgrade (a reload or the next visit).
      dispatch(planGenerationStoppedByLock());
      track("plan_generation_failed", "week", startedAt, {
        lessons_ready: lessonsReady,
        error_type: "account_locked",
        error_message: "account_locked",
      });
      return;
    }

    // The first lesson that now has a document can be opened straight away.
    const refreshed = await meService.getWindow(weekStart).catch(() => null);
    const firstDocument = refreshed?.classes
      .find((k) => k.timetableId === id)
      ?.lessons.find((l) => l.documentId);
    if (firstDocument?.documentId) {
      dispatch(firstLessonHrefSet(`${Routes.LESSON_PLAN}/${firstDocument.documentId}`));
    }
    dispatch(weekStatusChanged(problem ? "failed" : "done"));
    // The marker is what lets a reload retry: it goes only once every first-week lesson is
    // completed (unknown state keeps it).
    const allCompleted = refreshed
      ? classifyWeek(refreshed.classes.find((k) => k.timetableId === id)?.lessons ?? [])
          .canClearMarker
      : false;
    if (!problem && allCompleted) clearMarker(c.userId);
    track(problem ? "plan_generation_failed" : "plan_generation_completed", "week", startedAt, {
      lessons_ready: lessonsReady,
      ...(problem ? (failure ?? streamFailure({ slotsFailed })) : {}),
    });
  } catch (err) {
    posthog.captureException(err);
    dispatch(weekStatusChanged("failed"));
    track("plan_generation_failed", "week", startedAt, {
      lessons_ready: lessonsReady,
      ...describeFailure(err),
    });
  } finally {
    running.week = false;
    releaseLease(c.userId);
    invalidatePlanLimits();
    refresh(c);
  }
}

async function runTopics(c: PlanGenerationRunnerContext, id: string, weekStart: string) {
  if (running.topics) return;
  running.topics = true;
  const startedAt = Date.now();
  track("plan_generation_started", "topics", startedAt);
  const { dispatch } = c;
  dispatch(topicsStatusChanged({ status: "running", startedAt: Date.now() }));
  let ok = false;
  let recovered = false;
  try {
    const { contentLanguage, interfaceLocale } = c.getState().ui;
    const language = resolveEffectiveContentLanguage(contentLanguage, interfaceLocale);
    let result: { updated: number };
    try {
      result = await generateTopics(id, language);
    } catch (err) {
      // The connection was lost while the server may still be writing the topics: wait for them instead of
      // failing a run that is about to succeed (and paying for a second one on Retry).
      const updated = mayStillBeRunning(err) ? await waitForTopics(id) : 0;
      if (updated === 0) throw err;
      result = { updated };
      recovered = true;
    }
    const slots = await listLessons(id);
    dispatch(
      topicsLoaded(
        slots
          .filter((slot) => slot.slotType === "LESSON" && hasTopic(slot))
          .sort((a, b) => a.slotDate.localeCompare(b.slotDate))
          .slice(0, TOPICS_SHOWN),
      ),
    );
    ok = result.updated > 0;
    dispatch(topicsStatusChanged({ status: ok ? "done" : "failed" }));
    track(ok ? "plan_generation_completed" : "plan_generation_failed", "topics", startedAt, {
      topics_count: result.updated,
      ...(recovered ? { recovered_after_disconnect: 1 } : {}),
      ...(ok ? {} : { error_type: "no_topics", error_message: "updated 0" }),
    });
  } catch (err) {
    if (err instanceof AccountLockedError) {
      // Read-only lock (ENG-321): the API client opened the paywall; no failed banner next to it.
      dispatch(planGenerationStoppedByLock());
    } else {
      posthog.captureException(err);
      dispatch(topicsStatusChanged({ status: "failed" }));
    }
    track("plan_generation_failed", "topics", startedAt, { topics_count: 0, ...describeFailure(err) });
  } finally {
    running.topics = false;
    invalidatePlanLimits();
    refresh(c);
  }
  if (ok) await runWeek(c, id, weekStart);
  else releaseLease(c.userId);
}

function short(text: string): string {
  return text.length <= 60 ? text : `${text.slice(0, 60)}...`;
}

/** How long, and how often, a lost topics request waits for the server's run to save its topics. */
export const TOPICS_WAIT = { totalMs: 180_000, everyMs: 10_000 };

/**
 * After the topics request lost its connection: polls the class's lessons until the server's run has given every
 * coming lesson a topic (the run saves them all in one write), up to {@link TOPICS_WAIT}. Returns how many lessons have a
 * topic, 0 when they never arrived.
 */
async function waitForTopics(id: string): Promise<number> {
  const attempts = Math.ceil(TOPICS_WAIT.totalMs / TOPICS_WAIT.everyMs);
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, TOPICS_WAIT.everyMs));
    const slots = await listLessons(id).catch(() => null);
    // The server writes topics on lessons dated today or later only (past ones keep theirs, or none).
    const today = toLocalIso(new Date());
    const lessons = (slots ?? []).filter(
      (s) => s.slotType === "LESSON" && s.status !== "skipped" && s.slotDate >= today,
    );
    if (lessons.length > 0 && lessons.every(hasTopic)) {
      return (slots ?? []).filter(hasTopic).length;
    }
  }
  return 0;
}

/** Called right after the class is created; the work continues whatever is on screen. */
export function startPlanGeneration(
  c: PlanGenerationRunnerContext,
  timetableId: string,
  weekStartOverride?: string,
) {
  ctx = c;
  // Never run twice for the same class (double click, resume racing the flow).
  if (running.topics || running.week) return;
  const weekStart = weekStartOverride ?? toLocalIso(new Date());
  // Cross-tab lease: another live tab already generates this plan.
  if (!claimLease(c.userId, { timetableId, weekStart })) return;
  c.dispatch(planGenerationStarted({ timetableId, weekStart }));
  void runTopics(c, timetableId, weekStart);
}

/** Retry from the onboarding step or the background banner. */
export function retryPlanGeneration() {
  if (!ctx) return;
  const { timetableId, weekStart, topicsStatus } = ctx.getState().planGeneration;
  if (!timetableId || !weekStart) return;
  if (!claimLease(ctx.userId, { timetableId, weekStart })) return;
  if (topicsStatus === "failed") void runTopics(ctx, timetableId, weekStart);
  else void runWeek(ctx, timetableId, weekStart);
}

/** App-level context so Retry works after a reload, not only from the onboarding flow. */
export function setPlanGenerationContext(c: PlanGenerationRunnerContext) {
  ctx = c;
}

/** Bumps the refresh key when another tab clears the marker (its plan finished). */
export function watchPlanGenerationMarker(userId: string, dispatch: AppDispatch) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === markerKey(userId) && event.newValue === null) {
      dispatch(planGenerationRefreshRequested());
    }
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}

/**
 * After a reload (tab closed mid-generation): if the class still has lessons without
 * topics, or pending lessons in its free week, finish the plan. Uses the stored marker
 * (any onboarding mode, < 48h old) or, when allowed, the first class. Runs once per page
 * load, never while a run exists, and never while another tab holds the lease.
 */
export async function resumePlanGenerationIfNeeded(
  c: PlanGenerationRunnerContext,
  options: { allowFirstClass: boolean },
) {
  ctx = c;
  if (resumeAttempted) return;
  const marker = readMarker(c.userId);
  if (!marker && !options.allowFirstClass) return;
  resumeAttempted = true;
  const idle = () =>
    !running.topics && !running.week && !c.getState().planGeneration.timetableId;
  try {
    if (!idle()) return;
    const timetables = (await listTimetables()).sort((a, b) =>
      a.createdAt.localeCompare(b.createdAt),
    );
    const klass = marker ? timetables.find((t) => t.id === marker.timetableId) : timetables[0];
    if (!klass) {
      if (marker) clearMarker(c.userId);
      return;
    }
    const slots = await listLessons(klass.id);
    const topicsMissing = slots.some(
      (s) => s.slotType === "LESSON" && s.status !== "skipped" && !hasTopic(s),
    );

    const windowOf = async (from: string) => {
      const week = await meService.getWindow(from).catch(() => null);
      return week?.classes.find((k) => k.timetableId === klass.id)?.lessons ?? [];
    };

    // The 7-day window is fixed once chosen (the marker remembers its start); without a marker
    // (another device) it is the 7 days from today.
    const weekStart = marker?.weekStart ?? toLocalIso(new Date());
    if (!topicsMissing && !classifyWeek(await windowOf(weekStart)).needsWork) {
      if (marker) clearMarker(c.userId);
      return;
    }
    if (!idle()) return;

    if (topicsMissing) {
      startPlanGeneration(c, klass.id, weekStart);
    } else if (claimLease(c.userId, { timetableId: klass.id, weekStart })) {
      c.dispatch(planGenerationStarted({ timetableId: klass.id, weekStart }));
      c.dispatch(topicsStatusChanged({ status: "done" }));
      void runWeek(c, klass.id, weekStart);
    }
  } catch (err) {
    posthog.captureException(err);
  }
}
