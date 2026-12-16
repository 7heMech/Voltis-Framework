import { describe, expect, test } from "bun:test";

import { Argon2idDriver } from "#voltis/modules/Hashing/Drivers/Argon2idDriver";
import { CalibrationFailedError } from "#voltis/modules/Hashing/Errors/CalibrationFailedError";
import { Calibrator } from "#voltis/modules/Hashing/Internal/Calibrator";
import { HashAlgorithm } from "#voltis/modules/Hashing/Types/HashAlgorithm";
import { slowTestsEnabled } from "#voltis/modules/Testing/Internal/SlowTestGate";

// Convergence tests run real Argon2id calibration loops (multiple
// iterations × 2 sample hashes each). Cumulative time per file is
// ~6–10s on a modern host — too much for the default fast-feedback
// suite. They are gated behind `VOLTIS_TEST_SLOW=true` (which the
// `test:all:slow` package script sets) so the default `bun test`
// run stays under a couple of seconds.
//
// The CalibrationFailedError preflight tests below are not gated —
// they exit immediately via the synchronous budget check and add
// negligible time.
const slowTest = test.skipIf(slowTestsEnabled() === false);

/**
 * Calibrator runs real Argon2id hashes — these tests are slower than
 * the rest of the suite (each hash is ~5–30ms even at low params,
 * and the loop probes twice per iteration). Test durations are
 * bounded by the small memoryCost / timeCost values used here and
 * a generous tolerance window so the assertions don't flake.
 */
function makeDriver(memoryCost = 8192, timeCost = 1): Argon2idDriver
{
    return new Argon2idDriver({
        memoryCost,
        timeCost,
    });
}

describe("Calibrator", () => {
    describe("happy path", () => {
        slowTest("converges on parameters and returns a fully-shaped Argon2idHashInfo", async () => {
            // Generous target — we don't care about hitting it
            // exactly, we just care that the result shape is right
            // and the driver state was updated.
            const driver = makeDriver();
            const info = await Calibrator.calibrate(driver, {
                enabled: true,
                targetMs: 500,
                maxMemoryMb: 64,
            });

            expect(info.algorithm).toBe(HashAlgorithm.Argon2id);
            expect(info.version).toBe(19);
            expect(info.memoryCost).toBeGreaterThanOrEqual(8192);
            expect(info.timeCost).toBeGreaterThanOrEqual(1);
            expect(info.parallelisation).toBe(1);
        }, 30_000);

        slowTest("mutates the driver's parameters in place so subsequent .make calls use the new values", async () => {
            // The calibrator updates the driver via
            // updateCalibratedParameters(). The whole point is that
            // subsequent Hash.make calls (which read driver state
            // directly) pick up the change without further wiring.
            const driver = makeDriver();
            const startingMemory = driver.memoryCost;

            const info = await Calibrator.calibrate(driver, {
                enabled: true,
                targetMs: 500,
                maxMemoryMb: 64,
            });

            // Either memoryCost was bumped (if 8MB/t=1 came in under
            // 500ms) or timeCost was — at minimum, the returned info
            // matches the driver's current state.
            expect(driver.memoryCost).toBe(info.memoryCost);
            expect(driver.timeCost).toBe(info.timeCost);
            // It almost certainly scaled up from the tiny starting
            // point — assert that direction defensively.
            const scaledSomething = driver.memoryCost > startingMemory || driver.timeCost > 1;
            expect(scaledSomething).toBe(true);
        }, 30_000);
    });

    describe("convergence on small / slow hosts (the documented floor must be reachable)", () => {
        slowTest("memory already at the floor + oversized timeCost converges by scaling timeCost down, not by throwing", async () => {
            // Regression: the too-slow branch used to only scale
            // `memoryCost` down, never `timeCost`. Once memory
            // clamped at MINIMUM_MEMORY_KIB (19 MiB), subsequent
            // iterations re-applied the same (19 MiB, unchanged-t)
            // params, the loop exhausted its 8 iterations, and
            // CalibrationFailedError fired even though (19 MiB, t=1)
            // — the documented OWASP-recommended floor — was
            // reachable.
            //
            // To exercise the fix deterministically, start the
            // driver with memory ALREADY at the floor and a
            // deliberately oversized `timeCost`. Every iteration is
            // forced down the "memory cannot reduce further" branch
            // — and with the bug, that branch was a no-op. The fix
            // makes it scale `timeCost` down for the residual
            // factor, so the loop converges on `(19 MiB, small-t)`.
            //
            // `maxMemoryMb: 19` matches the floor, removing any
            // ambiguity about whether memory could go lower.
            // Pre-fix this test would throw CalibrationFailedError;
            // post-fix it returns a valid HashInfo.
            const nineteenMiBKib = 19 * 1024;
            // Start `timeCost` high enough that `(19 MiB, t)` is
            // well above any reasonable `targetMs` on any host —
            // guarantees the calibrator takes the too-slow branch
            // on every iteration, never the too-fast one. Combined
            // with memory already at the floor, every step is
            // forced down the "memory cannot reduce, scale time"
            // path the fix repairs.
            const startingTimeCost = 80;
            const driver = makeDriver(nineteenMiBKib, startingTimeCost);

            const info = await Calibrator.calibrate(driver, {
                enabled: true,
                targetMs: 50,
                maxMemoryMb: 19,
            });

            expect(info.algorithm).toBe(HashAlgorithm.Argon2id);
            // Memory should remain at the floor — the calibrator
            // never had room to lower it further.
            expect(info.memoryCost).toBe(nineteenMiBKib);
            // The fix's effect: `timeCost` came down from the
            // oversized starting value. Pre-fix this branch was a
            // no-op, the loop exhausted its iterations, and
            // CalibrationFailedError fired. The exact final value is
            // host-dependent; the assertion is the *direction* —
            // strictly less than the starting value.
            expect(info.timeCost).toBeLessThan(startingTimeCost);
            expect(info.timeCost).toBeGreaterThanOrEqual(1);
            // And the driver carries the same final state.
            expect(driver.memoryCost).toBe(info.memoryCost);
            expect(driver.timeCost).toBe(info.timeCost);
        }, 60_000);
    });

    describe("failure mode — CalibrationFailedError", () => {
        test("throws when the memory ceiling makes the target impossible to reach", async () => {
            // An impossibly tight budget: we want a target of 2000ms
            // but the cap is 1 MiB. The calibrator can't allocate
            // enough memory to slow the hash that much, and time
            // scaling alone won't get there inside the iteration
            // budget either. The whole point of the error is to
            // surface this case loudly rather than silently shipping
            // weak parameters.
            const driver = makeDriver();

            await expect(
                Calibrator.calibrate(driver, {
                    enabled: true,
                    targetMs: 5000,
                    maxMemoryMb: 1,
                })
            ).rejects.toBeInstanceOf(CalibrationFailedError);
        }, 30_000);

        test("the thrown error preserves the offending budget so the message is actionable", async () => {
            const driver = makeDriver();

            try
            {
                await Calibrator.calibrate(driver, {
                    enabled: true,
                    targetMs: 5000,
                    maxMemoryMb: 1,
                });
                throw new Error("expected CalibrationFailedError to be thrown");
            }
            catch (error: unknown)
            {
                expect(error).toBeInstanceOf(CalibrationFailedError);
                const calibrationError = error as CalibrationFailedError;
                expect(calibrationError.targetMs).toBe(5000);
                expect(calibrationError.maxMemoryMb).toBe(1);
            }
        }, 30_000);
    });
});
