import { AccountLockedError, ApiRequestError } from "@/services/api/client";

/**
 * Why a plan step failed, as the `error_type` and `error_message` of `plan_generation_failed`.
 * Coarse and free of personal data: never a prompt, a lesson's text or a server message body.
 */
export interface PlanFailure {
  error_type: string;
  error_message: string;
}

const MAX_MESSAGE = 120;

function short(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= MAX_MESSAGE ? line : `${line.slice(0, MAX_MESSAGE)}...`;
}

/** A failed request or a thrown error, classified. */
export function describeFailure(err: unknown): PlanFailure {
  if (err instanceof AccountLockedError) {
    return { error_type: "account_locked", error_message: "AccountLockedError" };
  }
  if (err instanceof ApiRequestError) {
    const code = err.code ? ` ${err.code}` : "";
    if (err.status === 0) {
      // No answer reached the browser: the connection was cut (a proxy's time limit, offline) or timed out.
      return {
        error_type: err.code === "timeout" ? "timeout" : "network",
        error_message: short(`ApiRequestError 0${code}`),
      };
    }
    return {
      error_type: err.status === 504 || err.status === 524 ? "timeout" : err.status >= 500 ? "server_error" : "http_error",
      error_message: short(`ApiRequestError ${err.status}${code}`),
    };
  }
  if (err instanceof Error) {
    // A fetch that lost its connection (generate-week's stream) throws a TypeError.
    const type = err.name === "AbortError" ? "aborted" : err instanceof TypeError ? "network" : "unknown";
    return { error_type: type, error_message: short(err.name) };
  }
  return { error_type: "unknown", error_message: "" };
}

/**
 * The failure of a streamed step that ended without an exception: the server's `error` event (its fixed text, e.g.
 * "Falha na geração semanal." or "HTTP 502"), one or more lessons that failed, or a stream that ended without `done`.
 */
export function streamFailure(reason: { serverError?: string | null; slotsFailed?: number; noDone?: boolean }): PlanFailure {
  if (reason.serverError) {
    const http = /^HTTP (\d{3})$/.exec(reason.serverError);
    return {
      error_type: http ? (Number(http[1]) >= 500 ? "server_error" : "http_error") : "server_error",
      error_message: short(reason.serverError),
    };
  }
  if (reason.slotsFailed && reason.slotsFailed > 0) {
    return { error_type: "lesson_failed", error_message: `${reason.slotsFailed} lesson(s) failed` };
  }
  if (reason.noDone) {
    return { error_type: "stream_cut", error_message: "stream ended without done" };
  }
  return { error_type: "unknown", error_message: "" };
}

/**
 * Whether a failed topics request may still be running on the server: no answer reached the browser, or a proxy
 * answered for it (502, 504, 524). The whole-year topic run can take over two minutes, longer than the connection
 * survives on the way (PostHog, Nov 2026: the browser gave up at 125 s, the server saved every topic seconds later).
 */
export function mayStillBeRunning(err: unknown): boolean {
  if (!(err instanceof ApiRequestError)) return err instanceof TypeError;
  return err.status === 0 || err.status === 502 || err.status === 503 || err.status === 504 || err.status === 524;
}
