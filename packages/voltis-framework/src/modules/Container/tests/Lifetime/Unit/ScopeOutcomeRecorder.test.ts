import { describe, expect, test } from "bun:test";

import { ScopeOutcomeRecorder } from "#voltis/modules/Container/Lifetime/ScopeOutcomeRecorder";
import type { ScopeFailureReason } from "#voltis/modules/Container/Types/ScopeOutcome";

/**
 * How a request, command or job scope ends, as the parties that can see
 * it fail record it: the first failure recorded is the one the scope is
 * disposed with, so the earliest cause is the one reported, and a scope
 * nobody saw fail completed.
 */

const EVERY_FAILURE_REASON: readonly ScopeFailureReason[] = ["threw", "producer-failed", "disconnected", "timed-out", "shutdown", "session-ended"];

describe("ScopeOutcomeRecorder", () => {
    test("a scope with no failure recorded completed", () => {
        expect(new ScopeOutcomeRecorder().outcome).toEqual({ outcome: "completed" });
    });

    test.each([...EVERY_FAILURE_REASON])("a scope that failed because of %s carries that reason", (reason) => {
        const recorder = new ScopeOutcomeRecorder();

        recorder.recordFailure(reason);

        expect(recorder.outcome).toEqual({ outcome: "failed", reason });
    });

    test("the first failure recorded wins: a later one, of any reason, never replaces the earliest cause", () => {
        const recorder = new ScopeOutcomeRecorder();

        recorder.recordFailure("threw");
        recorder.recordFailure("disconnected");
        recorder.recordFailure("shutdown");
        recorder.recordFailure("producer-failed");

        expect(recorder.outcome).toEqual({ outcome: "failed", reason: "threw" });
    });

    test.each([
        ["a timed-out attempt whose handle() then throws as the abort unwinds it", ["timed-out", "threw"], "timed-out"],
        ["a timed-out attempt cut off by a drain while it winds down", ["timed-out", "shutdown"], "timed-out"],
        ["an attempt that threw before its timeout came", ["threw", "timed-out"], "threw"],
        ["an attempt a drain cut off before its timeout came", ["shutdown", "timed-out"], "shutdown"],
    ] as const)("a job's timeout is a failure like any other, so the first recorded wins: %s", (_label, recordedReasons, expectedReason) => {
        const recorder = new ScopeOutcomeRecorder();

        for (const reason of recordedReasons)
        {
            recorder.recordFailure(reason);
        }

        expect(recorder.outcome).toEqual({ outcome: "failed", reason: expectedReason });
    });

    test("reading the outcome changes nothing: a failure recorded after a read still counts, and the first still wins", () => {
        const recorder = new ScopeOutcomeRecorder();

        expect(recorder.outcome).toEqual({ outcome: "completed" });

        recorder.recordFailure("disconnected");
        expect(recorder.outcome).toEqual({ outcome: "failed", reason: "disconnected" });

        recorder.recordFailure("threw");
        expect(recorder.outcome).toEqual({ outcome: "failed", reason: "disconnected" });
    });

    test("each recorder keeps its own scope's outcome", () => {
        const failedScope = new ScopeOutcomeRecorder();
        const completedScope = new ScopeOutcomeRecorder();

        failedScope.recordFailure("threw");

        expect(failedScope.outcome).toEqual({ outcome: "failed", reason: "threw" });
        expect(completedScope.outcome).toEqual({ outcome: "completed" });
    });

    test("carries the minification-safe displayName", () => {
        expect(ScopeOutcomeRecorder.displayName).toBe("ScopeOutcomeRecorder");
    });
});
