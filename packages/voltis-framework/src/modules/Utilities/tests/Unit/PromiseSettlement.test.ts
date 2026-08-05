import { describe, expect, test } from "bun:test";
import { PromiseSettlement } from "@voltis/modules/Utilities/PromiseSettlement/PromiseSettlement";
import { InvalidSettlementTimeoutError } from "@voltis/modules/Utilities/PromiseSettlement/Errors/InvalidSettlementTimeoutError";

/**
 * A promise that never fulfils and never rejects — the input that forces
 * every wait to run its window all the way out.
 */
function neverSettlingPromise(): Promise<never>
{
    return new Promise<never>(() => {});
}

function resolvesAfter(delayMs: number, resolvedValue: string): Promise<string>
{
    return new Promise((resolve) =>
    {
        setTimeout(() => resolve(resolvedValue), delayMs);
    });
}

/**
 * Awaits a call that is expected to reject and hands back the rejection
 * reason for path-pinning assertions. Fails loud if the call fulfils, so
 * a wrongly-green happy path can never satisfy a rejection test.
 */
async function captureRejection(pendingCall: Promise<unknown>): Promise<unknown>
{
    try
    {
        await pendingCall;
    }
    catch (caughtReason)
    {
        return caughtReason;
    }

    throw new Error("Expected the call to reject, but it fulfilled.");
}

/**
 * Records every unhandled-rejection report the runtime files while
 * installed. Installing the listener also keeps those reports out of the
 * runner's own output, so a test can assert on the noise without
 * producing any.
 */
class UnhandledRejectionWatcher
{
    private readonly capturedReasons: unknown[] = [];

    private readonly recordReason = (reason: unknown): void =>
    {
        this.capturedReasons.push(reason);
    };

    public install(): void
    {
        process.on("unhandledRejection", this.recordReason);
    }

    public uninstall(): void
    {
        process.off("unhandledRejection", this.recordReason);
    }

    public reasons(): readonly unknown[]
    {
        return this.capturedReasons;
    }

    /**
     * Unhandled-rejection reports are filed only after the rejecting turn
     * completes — give the event loop a couple of macrotask turns so any
     * pending report lands before the assertions run (and before
     * uninstall, which would let a late report escape into the runner).
     */
    public async waitForPendingReports(): Promise<void>
    {
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
}

/**
 * Wraps the global setTimeout / clearTimeout so a test can assert that
 * every timer created inside a span was also cleared inside it. The
 * wrappers delegate to the originals, so timing behaviour is unchanged.
 */
class TimerActivityRecorder
{
    private readonly originalSetTimeout: typeof globalThis.setTimeout = globalThis.setTimeout;
    private readonly originalClearTimeout: typeof globalThis.clearTimeout = globalThis.clearTimeout;
    private readonly createdTimerHandles: unknown[] = [];
    private readonly clearedTimerHandles: unknown[] = [];

    public install(): void
    {
        const recorder = this;

        // The wrappers only need the (callback, delay) call shape the code
        // under test uses; the casts bridge the global's extra overloads
        // and properties, which the pass-through delegation preserves.
        globalThis.setTimeout = function (...timerArguments: Parameters<typeof globalThis.setTimeout>)
        {
            const timerHandle = recorder.originalSetTimeout(...timerArguments);
            recorder.createdTimerHandles.push(timerHandle);
            return timerHandle;
        } as typeof globalThis.setTimeout;

        globalThis.clearTimeout = function (timerHandle: Parameters<typeof globalThis.clearTimeout>[0])
        {
            recorder.clearedTimerHandles.push(timerHandle);
            recorder.originalClearTimeout(timerHandle);
        } as typeof globalThis.clearTimeout;
    }

    public restore(): void
    {
        globalThis.setTimeout = this.originalSetTimeout;
        globalThis.clearTimeout = this.originalClearTimeout;
    }

    public createdTimerCount(): number
    {
        return this.createdTimerHandles.length;
    }

    public everyCreatedTimerWasCleared(): boolean
    {
        return this.createdTimerHandles.every(
            (timerHandle) => this.clearedTimerHandles.includes(timerHandle)
        );
    }
}

describe("PromiseSettlement", () => {
    describe("public export surface (voltis/utilities)", () => {
        test("the Utilities barrel re-exports the canonical PromiseSettlement class and its timeout error", async () => {
            const utilitiesPublicApi = await import("@voltis/modules/Utilities/main");

            expect(utilitiesPublicApi.PromiseSettlement).toBe(PromiseSettlement);
            expect(utilitiesPublicApi.InvalidSettlementTimeoutError).toBe(InvalidSettlementTimeoutError);
        });
    });

    describe("settledWithin() — fulfilment and rejection both count as settled", () => {
        test("an already-resolved promise reports true", async () => {
            await expect(
                PromiseSettlement.settledWithin(Promise.resolve("already done"), 1_000)
            ).resolves.toBe(true);
        });

        test("a promise that resolves inside the window reports true as soon as it settles, not at the window's end", async () => {
            const startedAt = performance.now();

            const settled = await PromiseSettlement.settledWithin(resolvesAfter(10, "late but inside"), 2_000);

            const elapsedMs = performance.now() - startedAt;

            expect(settled).toBe(true);
            // The promise settles at ~10 ms; waiting anywhere near the
            // 2 000 ms window would mean the race reports at window end
            // rather than at settlement.
            expect(elapsedMs).toBeLessThan(1_000);
        });

        test("a never-settling promise reports false once the window elapses — the wait is bounded, never open-ended", async () => {
            const startedAt = performance.now();

            const settled = await PromiseSettlement.settledWithin(neverSettlingPromise(), 30);

            const elapsedMs = performance.now() - startedAt;

            // false has exactly one source: the window timer firing — no
            // other branch resolves false.
            expect(settled).toBe(false);
            // Lower bound with a little slack for scheduler granularity;
            // upper bound proves the wait stayed bounded instead of hanging
            // on the never-settling input.
            expect(elapsedMs).toBeGreaterThanOrEqual(25);
            expect(elapsedMs).toBeLessThan(5_000);
        });

        test("a rejecting promise counts as settled — and the race observes the rejection, so no unhandled-rejection report is ever filed", async () => {
            // This quietness IS the method's contract: settledWithin
            // attaches its own rejection handler to the timed promise, so a
            // promise that fails while being timed never trips the
            // runtime's unhandled-rejection reporting. The caller keeps the
            // original promise for any handlers it wants to attach itself.
            const rejectionWatcher = new UnhandledRejectionWatcher();
            rejectionWatcher.install();

            try
            {
                const settled = await PromiseSettlement.settledWithin(
                    Promise.reject(new Error("settledWithin must observe this rejection")),
                    1_000
                );

                expect(settled).toBe(true);

                await rejectionWatcher.waitForPendingReports();

                expect(rejectionWatcher.reasons()).toEqual([]);
            }
            finally
            {
                rejectionWatcher.uninstall();
            }
        });

        test("a promise rejecting with a non-Error string still counts as settled", async () => {
            await expect(
                PromiseSettlement.settledWithin(Promise.reject("torn down mid-flight"), 1_000)
            ).resolves.toBe(true);
        });
    });

    describe("fulfilledWithin() — only fulfilment counts; a rejection is the caller's to handle", () => {
        test("an already-resolved promise reports true", async () => {
            await expect(
                PromiseSettlement.fulfilledWithin(Promise.resolve("already done"), 1_000)
            ).resolves.toBe(true);
        });

        test("a promise that fulfils inside the window reports true", async () => {
            await expect(
                PromiseSettlement.fulfilledWithin(resolvesAfter(10, "inside the window"), 2_000)
            ).resolves.toBe(true);
        });

        test("a never-settling promise reports false once the window elapses — the wait is bounded, never open-ended", async () => {
            const startedAt = performance.now();

            const fulfilled = await PromiseSettlement.fulfilledWithin(neverSettlingPromise(), 30);

            const elapsedMs = performance.now() - startedAt;

            expect(fulfilled).toBe(false);
            expect(elapsedMs).toBeGreaterThanOrEqual(25);
            expect(elapsedMs).toBeLessThan(5_000);
        });

        test("a rejecting promise propagates the ORIGINAL error — reference-identical, not a wrapper and not a quiet false", async () => {
            const originalFailure = new Error("the underlying operation failed in its own words");

            const caughtReason = await captureRejection(
                PromiseSettlement.fulfilledWithin(Promise.reject(originalFailure), 1_000)
            );

            // Reference identity pins that no wrapping, re-throwing, or
            // message-copying happened on the way out.
            expect(caughtReason).toBe(originalFailure);

            await expect(
                PromiseSettlement.fulfilledWithin(Promise.reject(new Error("a second, separately-created failure")), 1_000)
            ).rejects.toThrow("a second, separately-created failure");
        });

        test("a promise rejecting with a non-Error string propagates that value as-is", async () => {
            const caughtReason = await captureRejection(
                PromiseSettlement.fulfilledWithin(Promise.reject("plain string reason"), 1_000)
            );

            expect(caughtReason).toBe("plain string reason");
        });
    });

    describe("window validation — both methods refuse non-finite or negative windows with InvalidSettlementTimeoutError", () => {
        const invalidWindows: readonly number[] = [
            Number.NaN,
            -1,
            Number.POSITIVE_INFINITY,
            Number.NEGATIVE_INFINITY,
        ];

        test("settledWithin rejects NaN, -1, Infinity and -Infinity, naming the received value in the message", async () => {
            for (const invalidWindow of invalidWindows)
            {
                const caughtReason = await captureRejection(
                    PromiseSettlement.settledWithin(Promise.resolve("ok"), invalidWindow)
                );

                // instanceof plus the guard's own phrasing pins the
                // rejection to the window guard, not to any promise
                // machinery failure.
                expect(caughtReason).toBeInstanceOf(InvalidSettlementTimeoutError);
                expect((caughtReason as Error).message).toContain("finite, non-negative");
                expect((caughtReason as Error).message).toContain(`received ${invalidWindow}`);
            }
        });

        test("fulfilledWithin rejects NaN, -1, Infinity and -Infinity, naming the received value in the message", async () => {
            for (const invalidWindow of invalidWindows)
            {
                const caughtReason = await captureRejection(
                    PromiseSettlement.fulfilledWithin(Promise.resolve("ok"), invalidWindow)
                );

                expect(caughtReason).toBeInstanceOf(InvalidSettlementTimeoutError);
                expect((caughtReason as Error).message).toContain("finite, non-negative");
                expect((caughtReason as Error).message).toContain(`received ${invalidWindow}`);
            }
        });

        test("Regression: the window is validated BEFORE the settlement signal is derived — an invalid window with a rejecting promise throws the guard error without orphaning a derived promise into an unhandled-rejection report", async () => {
            // The bug class: deriving `promise.then(() => true)` first and
            // validating inside the race meant a guard throw orphaned the
            // freshly-derived chain, whose rejection was then filed as
            // unhandled — the very noise the class promises never to make.
            const rejectionWatcher = new UnhandledRejectionWatcher();
            rejectionWatcher.install();

            try
            {
                // The test owns the caller-side rejection: this handler is
                // the caller's, so any report the watcher captures can only
                // come from a chain the implementation derived and dropped.
                const callerOwnedRejection = Promise.reject(new Error("caller-owned failure"));
                callerOwnedRejection.catch(() => {});

                const caughtReason = await captureRejection(
                    PromiseSettlement.fulfilledWithin(callerOwnedRejection, Number.NaN)
                );

                expect(caughtReason).toBeInstanceOf(InvalidSettlementTimeoutError);

                await rejectionWatcher.waitForPendingReports();

                expect(rejectionWatcher.reasons()).toEqual([]);
            }
            finally
            {
                rejectionWatcher.uninstall();
            }
        });

        test("windows above the 32-bit timer ceiling are refused — MAX_WINDOW_MS is legal, one millisecond more is not", async () => {
            // Regression: setTimeout clamps a beyond-32-bit delay to ~1ms
            // with only a runtime warning, so a ~25-day window silently
            // behaved as an instant "did not settle" — the exact
            // silent-coercion hazard the guard exists to surface.
            await expect(
                PromiseSettlement.settledWithin(Promise.resolve("ok"), PromiseSettlement.MAX_WINDOW_MS)
            ).resolves.toBe(true);

            for (const oversizedWindow of [PromiseSettlement.MAX_WINDOW_MS + 1, 2 ** 31, Number.MAX_SAFE_INTEGER])
            {
                const settledReason = await captureRejection(
                    PromiseSettlement.settledWithin(Promise.resolve("ok"), oversizedWindow)
                );
                const fulfilledReason = await captureRejection(
                    PromiseSettlement.fulfilledWithin(Promise.resolve("ok"), oversizedWindow)
                );

                expect(settledReason).toBeInstanceOf(InvalidSettlementTimeoutError);
                expect((settledReason as Error).message).toContain("32-bit timer ceiling");
                expect(fulfilledReason).toBeInstanceOf(InvalidSettlementTimeoutError);
                expect((fulfilledReason as Error).message).toContain(`received ${oversizedWindow}`);
            }
        });
    });

    describe("a rejection arriving AFTER the window already reported false stays observed", () => {
        test("neither method files an unhandled-rejection report for a promise that rejects after its wait timed out — the race's own subscription absorbs the late failure", async () => {
            const rejectionWatcher = new UnhandledRejectionWatcher();
            rejectionWatcher.install();

            try
            {
                let rejectLater: ((reason: Error) => void) | null = null;
                const laterRejecting = new Promise<never>((_, reject) =>
                {
                    rejectLater = reject;
                });

                const settled = await PromiseSettlement.settledWithin(laterRejecting, 20);
                const fulfilled = await PromiseSettlement.fulfilledWithin(laterRejecting, 20);

                expect(settled).toBe(false);
                expect(fulfilled).toBe(false);

                rejectLater!(new Error("failure landing after both waits gave up"));

                await rejectionWatcher.waitForPendingReports();

                expect(rejectionWatcher.reasons()).toEqual([]);
            }
            finally
            {
                rejectionWatcher.uninstall();
            }
        });
    });

    describe("zero and negative-zero windows are legal", () => {
        test("a zero window still reports true for an already-settled promise — the settlement microtask beats the 0 ms timer macrotask", async () => {
            await expect(PromiseSettlement.settledWithin(Promise.resolve("ok"), 0)).resolves.toBe(true);
            await expect(PromiseSettlement.fulfilledWithin(Promise.resolve("ok"), 0)).resolves.toBe(true);
        });

        test("a zero window reports false for a never-settling promise", async () => {
            await expect(PromiseSettlement.settledWithin(neverSettlingPromise(), 0)).resolves.toBe(false);
            await expect(PromiseSettlement.fulfilledWithin(neverSettlingPromise(), 0)).resolves.toBe(false);
        });

        test("negative zero passes the guard — IEEE 754's -0 is not less than zero — and behaves as a plain zero window", async () => {
            await expect(PromiseSettlement.settledWithin(Promise.resolve("ok"), -0)).resolves.toBe(true);
            await expect(PromiseSettlement.fulfilledWithin(neverSettlingPromise(), -0)).resolves.toBe(false);
        });
    });

    describe("timer hygiene — the window timer never outlives the wait", () => {
        test("a 60 s window against an already-settled promise returns promptly and clears its timer — a leaked handle would pin the event loop and hold the runner open long after this file finished", async () => {
            // The pin: if the race stopped clearing its timer, each call
            // here would leave a live 60 000 ms handle keeping the event
            // loop alive — the classic symptom being a test run that hangs
            // at exit rather than a red assertion. The recorder turns that
            // leak into an immediate failure instead.
            const timerRecorder = new TimerActivityRecorder();
            timerRecorder.install();

            let settledResult = false;
            let fulfilledResult = false;

            try
            {
                const startedAt = performance.now();

                settledResult = await PromiseSettlement.settledWithin(Promise.resolve("done"), 60_000);
                fulfilledResult = await PromiseSettlement.fulfilledWithin(Promise.resolve("done"), 60_000);

                expect(performance.now() - startedAt).toBeLessThan(5_000);
            }
            finally
            {
                timerRecorder.restore();
            }

            expect(settledResult).toBe(true);
            expect(fulfilledResult).toBe(true);

            // Exactly one window timer per call, and both were cleared
            // before the calls returned — the clearTimeout runs in the
            // race's finally, ahead of the awaited value reaching us.
            expect(timerRecorder.createdTimerCount()).toBe(2);
            expect(timerRecorder.everyCreatedTimerWasCleared()).toBe(true);
        });
    });
});
