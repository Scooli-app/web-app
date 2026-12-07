/** Small localStorage helpers for onboarding; every access tolerates storage being unavailable. */
const STEP_TWO_PREFIX = "scooli:onb2:";

export interface StepTwoSelection {
  years: number[];
  subjectIds: string[];
}

export function readStepTwoSelection(userId: string | null | undefined): StepTwoSelection | null {
  if (!userId) return null;
  try {
    const raw = window.localStorage.getItem(STEP_TWO_PREFIX + userId);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StepTwoSelection>;
    if (!Array.isArray(parsed.years) || !Array.isArray(parsed.subjectIds)) return null;
    return { years: parsed.years, subjectIds: parsed.subjectIds };
  } catch {
    return null;
  }
}

export function writeStepTwoSelection(
  userId: string | null | undefined,
  selection: StepTwoSelection,
) {
  if (!userId) return;
  try {
    window.localStorage.setItem(STEP_TWO_PREFIX + userId, JSON.stringify(selection));
  } catch {
    // Best effort.
  }
}

/**
 * Mirrors the step-2 selection (including an emptied one) once the teacher edited it;
 * it is removed only after saveProfile succeeds (clearStepTwoSelection).
 */
export function persistStepTwoSelection(
  userId: string | null | undefined,
  selection: StepTwoSelection,
  state: { profileDone: boolean; edited: boolean },
) {
  if (state.profileDone || !state.edited) return;
  writeStepTwoSelection(userId, selection);
}

export function clearStepTwoSelection(userId: string | null | undefined) {
  if (!userId) return;
  try {
    window.localStorage.removeItem(STEP_TWO_PREFIX + userId);
  } catch {
    // Best effort.
  }
}

const FIRST_CLASS_PREFIX = "scooli:onb2:class:";

/** The class form (step 3) as typed so far: a reload or the phone's Back must not empty it. */
export interface FirstClassForm {
  year: number | null;
  subject: string | null;
  classLabel: string;
  lessons: Record<string, number>;
  taughtNotes: string;
  taughtKeys: string[];
}

export function readFirstClassForm(userId: string | null | undefined): FirstClassForm | null {
  if (!userId) return null;
  try {
    const raw = window.localStorage.getItem(FIRST_CLASS_PREFIX + userId);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<FirstClassForm>;
    if (
      typeof parsed.classLabel !== "string" ||
      typeof parsed.taughtNotes !== "string" ||
      typeof parsed.lessons !== "object" ||
      parsed.lessons === null ||
      !Array.isArray(parsed.taughtKeys)
    ) {
      return null;
    }
    return {
      year: typeof parsed.year === "number" ? parsed.year : null,
      subject: typeof parsed.subject === "string" ? parsed.subject : null,
      classLabel: parsed.classLabel,
      lessons: parsed.lessons,
      taughtNotes: parsed.taughtNotes,
      taughtKeys: parsed.taughtKeys,
    };
  } catch {
    return null;
  }
}

export function writeFirstClassForm(userId: string | null | undefined, form: FirstClassForm) {
  if (!userId) return;
  try {
    window.localStorage.setItem(FIRST_CLASS_PREFIX + userId, JSON.stringify(form));
  } catch {
    // Best effort.
  }
}

export function clearFirstClassForm(userId: string | null | undefined) {
  if (!userId) return;
  try {
    window.localStorage.removeItem(FIRST_CLASS_PREFIX + userId);
  } catch {
    // Best effort.
  }
}
