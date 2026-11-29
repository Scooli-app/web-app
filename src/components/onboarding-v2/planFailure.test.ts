import { describe, expect, it } from "vitest";
import { describeFailure, mayStillBeRunning, streamFailure } from "@/components/onboarding-v2/planFailure";
import { ApiRequestError } from "@/services/api/client";

describe("plan failure details", () => {
  it("classifies failed requests without forwarding the server's message", () => {
    expect(describeFailure(new ApiRequestError("Turma de Ana não encontrada", 404, null))).toEqual({
      error_type: "http_error",
      error_message: "ApiRequestError 404",
    });
    expect(describeFailure(new ApiRequestError("x", 0, null)).error_type).toBe("network");
    expect(describeFailure(new ApiRequestError("x", 0, "timeout")).error_type).toBe("timeout");
    expect(describeFailure(new ApiRequestError("x", 504, null)).error_type).toBe("timeout");
    expect(describeFailure(new ApiRequestError("x", 502, null)).error_type).toBe("server_error");
    expect(describeFailure(new TypeError("Failed to fetch"))).toEqual({
      error_type: "network",
      error_message: "TypeError",
    });
    expect(describeFailure("weird")).toEqual({ error_type: "unknown", error_message: "" });
  });

  it("explains a stream that ended badly", () => {
    expect(streamFailure({ serverError: "HTTP 502" })).toEqual({ error_type: "server_error", error_message: "HTTP 502" });
    expect(streamFailure({ serverError: "HTTP 409" }).error_type).toBe("http_error");
    expect(streamFailure({ slotsFailed: 2 })).toEqual({ error_type: "lesson_failed", error_message: "2 lesson(s) failed" });
    expect(streamFailure({ noDone: true }).error_type).toBe("stream_cut");
  });

  it("waits only when the topics run may still be going on the server", () => {
    expect(mayStillBeRunning(new ApiRequestError("x", 0, null))).toBe(true);
    expect(mayStillBeRunning(new ApiRequestError("x", 504, null))).toBe(true);
    expect(mayStillBeRunning(new ApiRequestError("x", 500, null))).toBe(false);
    expect(mayStillBeRunning(new ApiRequestError("x", 403, null))).toBe(false);
    expect(mayStillBeRunning(new TypeError("Failed to fetch"))).toBe(true);
  });
});
