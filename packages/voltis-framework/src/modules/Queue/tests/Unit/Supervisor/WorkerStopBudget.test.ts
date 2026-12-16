import { describe, expect, test } from "bun:test";

import { QueueSettings } from "#voltis/modules/Queue/QueueSettings";
import { WorkerStopBudget } from "#voltis/modules/Queue/Supervisor/WorkerStopBudget";
import { QueueWorker } from "#voltis/modules/Queue/Worker/QueueWorker";
import { DEFAULT_SHUTDOWN_TIMEOUT_MS } from "#voltis/modules/System/Config/ShutdownConfig";
import { PromiseSettlement } from "#voltis/modules/Utilities/PromiseSettlement/PromiseSettlement";

/**
 * `WorkerStopBudget` is how long a worker may take to stop once asked: its
 * drain, the 10 s it then waits for a stopped job's code, the application
 * shutdown after that, and a 5 s buffer for the exit.
 * Each worker reports its own when it is ready; a stopping supervisor
 * waits up to the longest before it force-kills the workers still running,
 * through one timer, so the budget is capped at the longest wait one
 * timer can arm. A worker that has not reported yet counts as the
 * fallback, built from the defaults. The supervisor and `queue:stop` read
 * a budget from another process, so `isWithinDomain()` admits exactly the
 * values `of()` can produce.
 */

const TIMER_CEILING_MS = 2_147_483_647;

describe("WorkerStopBudget.of() adds the drain, the wait after it, the shutdown and a 5 s buffer, capped at the longest wait one timer can arm", () =>
{
    test("a 30 s drain and a 30 s shutdown give 75 s", () =>
    {
        expect(WorkerStopBudget.BUFFER_MS).toBe(5_000);
        expect(WorkerStopBudget.UNSETTLED_WORK_GRACE_MS).toBe(10_000);
        expect(WorkerStopBudget.of(30_000, 30_000)).toBe(75_000);
    });

    test("a drain and a shutdown of nothing still leave the wait after the drain and the buffer for the exit", () =>
    {
        expect(WorkerStopBudget.of(0, 0)).toBe(15_000);
    });

    test("the wait after the drain is the worker's own wait for a stopped job's code", () =>
    {
        // Regression: the budget once left this wait out, so a supervisor
        // could force-kill a worker that was still waiting, as designed,
        // for the code of a job its drain had stopped.
        expect(WorkerStopBudget.UNSETTLED_WORK_GRACE_MS).toBe(QueueWorker.UNSETTLED_WORK_GRACE_MS);
    });

    test("the cap is the timer ceiling, 2^31 - 1 ms, past which a timer fires at once instead", () =>
    {
        expect(WorkerStopBudget.MAXIMUM_MS).toBe(TIMER_CEILING_MS);
        expect(WorkerStopBudget.MAXIMUM_MS).toBe(PromiseSettlement.MAX_WINDOW_MS);
    });

    test("a sum that reaches the cap exactly is the cap, and one a millisecond short is kept as it is", () =>
    {
        expect(WorkerStopBudget.of(TIMER_CEILING_MS - 15_000, 0)).toBe(TIMER_CEILING_MS);
        expect(WorkerStopBudget.of(TIMER_CEILING_MS - 15_001, 0)).toBe(TIMER_CEILING_MS - 1);
    });

    test("a drain and a shutdown each at the timer ceiling are capped, not summed past it", () =>
    {
        // Each part is valid on its own, and both are carried: a budget past
        // the ceiling would make the supervisor's wait fire at once and
        // force-kill a worker that was stopping as asked.
        expect(WorkerStopBudget.of(TIMER_CEILING_MS, TIMER_CEILING_MS)).toBe(TIMER_CEILING_MS);
    });

    test("every budget of() produces from parts within their domains is one isWithinDomain() admits", () =>
    {
        const partsInDomain = [0, 1, 30_000, 86_400_000, TIMER_CEILING_MS];

        for (const drainTimeoutMs of partsInDomain)
        {
            for (const shutdownTimeoutMs of partsInDomain.filter((partMs) => partMs >= 1))
            {
                expect(WorkerStopBudget.isWithinDomain(WorkerStopBudget.of(drainTimeoutMs, shutdownTimeoutMs))).toBe(true);
            }
        }
    });
});

describe("WorkerStopBudget.FALLBACK_MS stands in for a worker that has not reported its own budget", () =>
{
    test("it is the default drain, the wait after it, the default shutdown ceiling and the buffer: 30 s, 10 s, 30 s and 5 s", () =>
    {
        expect(WorkerStopBudget.FALLBACK_MS).toBe(75_000);
        expect(WorkerStopBudget.FALLBACK_MS).toBe(
            QueueSettings.DEFAULT_DRAIN_TIMEOUT_MS
            + WorkerStopBudget.UNSETTLED_WORK_GRACE_MS
            + DEFAULT_SHUTDOWN_TIMEOUT_MS
            + WorkerStopBudget.BUFFER_MS
        );
    });

    test("it is what of() gives a worker on the defaults, so an unreported worker is waited for as long as a default one", () =>
    {
        expect(WorkerStopBudget.FALLBACK_MS).toBe(
            WorkerStopBudget.of(QueueSettings.DEFAULT_DRAIN_TIMEOUT_MS, DEFAULT_SHUTDOWN_TIMEOUT_MS)
        );
        expect(WorkerStopBudget.isWithinDomain(WorkerStopBudget.FALLBACK_MS)).toBe(true);
    });
});

describe("WorkerStopBudget.isWithinDomain() admits whole milliseconds from 1 to the timer ceiling, and nothing else", () =>
{
    test("the edges of the domain, 1 ms and the ceiling, are admitted", () =>
    {
        expect(WorkerStopBudget.isWithinDomain(1)).toBe(true);
        expect(WorkerStopBudget.isWithinDomain(TIMER_CEILING_MS)).toBe(true);
    });

    test("one past each edge is refused: 0 ms would force-kill at once, and past the ceiling a timer fires at once", () =>
    {
        expect(WorkerStopBudget.isWithinDomain(0)).toBe(false);
        expect(WorkerStopBudget.isWithinDomain(TIMER_CEILING_MS + 1)).toBe(false);
    });

    test("negative zero and negative budgets are refused", () =>
    {
        expect(WorkerStopBudget.isWithinDomain(-0)).toBe(false);
        expect(WorkerStopBudget.isWithinDomain(-1)).toBe(false);
        expect(WorkerStopBudget.isWithinDomain(-65_000)).toBe(false);
    });

    test("a fraction of a millisecond is refused, below and above 1", () =>
    {
        expect(WorkerStopBudget.isWithinDomain(0.5)).toBe(false);
        expect(WorkerStopBudget.isWithinDomain(1.5)).toBe(false);
        expect(WorkerStopBudget.isWithinDomain(65_000.25)).toBe(false);
    });

    test("NaN and both infinities are refused", () =>
    {
        expect(WorkerStopBudget.isWithinDomain(Number.NaN)).toBe(false);
        expect(WorkerStopBudget.isWithinDomain(Number.POSITIVE_INFINITY)).toBe(false);
        expect(WorkerStopBudget.isWithinDomain(Number.NEGATIVE_INFINITY)).toBe(false);
    });

    test("integers past 2^53 are refused, being past the ceiling and no longer exact", () =>
    {
        expect(WorkerStopBudget.isWithinDomain(2 ** 53)).toBe(false);
        expect(WorkerStopBudget.isWithinDomain(1e21)).toBe(false);
        expect(WorkerStopBudget.isWithinDomain(Number.MAX_VALUE)).toBe(false);
    });

    test("a value that is not a number is refused, however much it looks like one", () =>
    {
        const notNumbers: readonly unknown[] = [
            "65000",
            "1e3",
            65_000n,
            null,
            undefined,
            true,
            [65_000],
            { stopBudgetMs: 65_000 },
            new Number(65_000),
        ];

        for (const candidate of notNumbers)
        {
            expect(WorkerStopBudget.isWithinDomain(candidate)).toBe(false);
        }
    });
});
