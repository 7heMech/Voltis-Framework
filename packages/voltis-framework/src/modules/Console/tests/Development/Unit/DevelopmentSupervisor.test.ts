import { describe, expect, test } from "bun:test";

import { DevelopmentSupervisor } from "@voltis/modules/Console/Development/DevelopmentSupervisor";
import { DetachedServerStopper } from "@voltis/modules/Console/ServerControl/DetachedServerStopper";
import { ProcessTerminator } from "@voltis/modules/Server/Instance/ProcessTerminator";

/**
 * `voltis dev`'s supervisor takes shorter windows and waits from a test,
 * so its rules can be checked without real time passing. `dev` itself
 * gives none, so what it runs with is the defaults pinned here: a
 * test's short timings can never hide a default that changed.
 */
describe("DevelopmentSupervisor's default timings", () =>
{
    test("each default is the value dev has always run with, and the server's stop waits are server:stop's own", () =>
    {
        expect(DevelopmentSupervisor.DEFAULT_TIMINGS).toEqual({
            changeSettlingWindowMs: 100,
            listeningPollIntervalMs: 50,
            listeningWaitMs: 60_000,
            viteStopWaitMs: 5_000,
            duplicateSignalWindowMs: 500,
            exitJudgementDelayMs: 100,
            serverFallbackStopWaitMs: DetachedServerStopper.FALLBACK_WAIT_MS,
            serverStopAllowanceMs: DetachedServerStopper.SHUTDOWN_BUDGET_BUFFER_MS,
            forcedKillWaitMs: ProcessTerminator.FORCED_KILL_WAIT_MS,
        });
        expect(Object.isFrozen(DevelopmentSupervisor.DEFAULT_TIMINGS)).toBe(true);
    });
});
