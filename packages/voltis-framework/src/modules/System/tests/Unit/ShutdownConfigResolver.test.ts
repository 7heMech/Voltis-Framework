import { describe, expect, test } from "bun:test";

import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { InvalidShutdownTimeoutError } from "@voltis/modules/System/Config/InvalidShutdownTimeoutError";
import { ShutdownConfigResolver } from "@voltis/modules/System/Config/ShutdownConfigResolver";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import {
    ensureTestLoggerBootstrapped,
    flushTestLogger,
    installCapturingLogger,
} from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * The value-domain contract of the `app.shutdown` block: which shapes fall
 * back to the framework defaults, which values are accepted verbatim, and
 * which fail the boot loud with `InvalidShutdownTimeoutError`. Driven
 * directly against the resolver — the assembled-boot concerns (which boot
 * layer rejects an env-supplied value, the warning reaching the console
 * transport) stay with the feature tier in
 * `tests/Feature/Boot/ShutdownConfig.feature.test.ts`.
 */

// The drain-exceeds-ceiling comparison logs through the global logger.
ensureTestLoggerBootstrapped();

function captureSynchronouslyThrownError(action: () => unknown): unknown
{
    try
    {
        action();
    }
    catch (error)
    {
        return error;
    }

    throw new Error("Expected the action to throw, but it completed.");
}

/** The rejection captured for `shape`, asserted to be the resolver's own error class. */
function captureRejection(shape: unknown): InvalidShutdownTimeoutError
{
    const thrownError = captureSynchronouslyThrownError(() => ShutdownConfigResolver.resolve(shape));

    expect(thrownError).toBeInstanceOf(InvalidShutdownTimeoutError);

    return thrownError as InvalidShutdownTimeoutError;
}

function countCeilingWarnings(capturingTransport: CapturingTransport): number
{
    return capturingTransport.records().filter(
        (record) => record.channel === "Application"
            && record.level === LogLevel.WARN
            && record.message.includes("exceeds the overall")
    ).length;
}

describe("ShutdownConfigResolver", () => {
    describe("the block is optional — absent shapes fall back to the framework defaults", () => {
        test("an absent block resolves to the documented defaults: a 10000ms drain window inside a 30000ms overall ceiling", () => {
            // The literals are deliberate: deriving the expectation from the
            // DEFAULT_* constants would be a tautology that stays green if a
            // default drifts. These numbers are the documented contract
            // (config/app.ts scaffolding, env.schema.ts defaults, the
            // Kubernetes-grace rationale on the 30s ceiling).
            const resolved = ShutdownConfigResolver.resolve(undefined);

            expect(resolved.httpDrainTimeoutMs).toBe(10_000);
            expect(resolved.timeoutMs).toBe(30_000);
        });

        test("a null block is treated exactly like an absent one — both timings fall back to the defaults", () => {
            // The one place a null is tolerated: a null on either individual
            // key is rejected (see the malformed-value groups below).
            const resolved = ShutdownConfigResolver.resolve(null);

            expect(resolved.httpDrainTimeoutMs).toBe(10_000);
            expect(resolved.timeoutMs).toBe(30_000);
        });

        test("an empty block names neither key, so both fall back to the defaults", () => {
            const resolved = ShutdownConfigResolver.resolve({});

            expect(resolved.httpDrainTimeoutMs).toBe(10_000);
            expect(resolved.timeoutMs).toBe(30_000);
        });

        test("a partial block supplying only timeoutMs leaves httpDrainTimeoutMs on its default", () => {
            const resolved = ShutdownConfigResolver.resolve({ timeoutMs: 5_000 });

            expect(resolved.httpDrainTimeoutMs).toBe(10_000);
            expect(resolved.timeoutMs).toBe(5_000);
        });

        test("a partial block supplying only httpDrainTimeoutMs leaves timeoutMs on its default", () => {
            const resolved = ShutdownConfigResolver.resolve({ httpDrainTimeoutMs: 250 });

            expect(resolved.httpDrainTimeoutMs).toBe(250);
            expect(resolved.timeoutMs).toBe(30_000);
        });
    });

    describe("a present block of the wrong type fails loud — never a silent fall-back to the defaults", () => {
        // `shutdown: 5000` is the give-away misconfiguration: an operator
        // who believes they set the overall ceiling must not ship with a
        // 10s drain inside a 30s watchdog and no signal at all. Every case
        // pins the BLOCK-level rejection, not a per-key one.
        test("a number is rejected, naming the block and the expected object shape", () => {
            const error = captureRejection(5000);

            expect(error.message).toContain("'app.shutdown'");
            expect(error.message).toContain("an object with optional 'httpDrainTimeoutMs' and 'timeoutMs' keys");
            expect(error.message).toContain("received 5000");
        });

        test("a string is rejected — a mode-like value is not a timings object", () => {
            const error = captureRejection("fast");

            expect(error.message).toContain("'app.shutdown'");
            expect(error.message).toContain("an object with optional 'httpDrainTimeoutMs' and 'timeoutMs' keys");
        });

        test("an array is rejected — typeof [] is 'object', so the guard must check for arrays explicitly", () => {
            const error = captureRejection([10_000, 30_000]);

            expect(error.message).toContain("'app.shutdown'");
            expect(error.message).toContain("an object with optional 'httpDrainTimeoutMs' and 'timeoutMs' keys");
        });

        test("a boolean is rejected — 'shutdown: true' configures nothing", () => {
            const error = captureRejection(true);

            expect(error.message).toContain("'app.shutdown'");
            expect(error.message).toContain("an object with optional 'httpDrainTimeoutMs' and 'timeoutMs' keys");
        });
    });

    describe("valid explicit timings resolve verbatim", () => {
        test("httpDrainTimeoutMs: 0 — the documented no-grace-window mode — is accepted alongside an explicit ceiling", () => {
            const resolved = ShutdownConfigResolver.resolve({ httpDrainTimeoutMs: 0, timeoutMs: 2_000 });

            expect(resolved.httpDrainTimeoutMs).toBe(0);
            expect(resolved.timeoutMs).toBe(2_000);
        });

        test("timeoutMs: 1 is accepted — the smallest legal overall ceiling sits exactly on the inclusive boundary", () => {
            // The boundary partner of the `timeoutMs: 0` rejection below:
            // one millisecond lower fails, pinning the minimum as inclusive
            // rather than off by one.
            const resolved = ShutdownConfigResolver.resolve({ timeoutMs: 1 });

            expect(resolved.timeoutMs).toBe(1);
        });

        test("negative zero is accepted for httpDrainTimeoutMs and passes through verbatim — it is the zero window, not a negative value", () => {
            // -0 passes Number.isSafeInteger and `-0 < 0` is false. The
            // resolved value keeps the sign bit, which is harmless: every
            // downstream comparison (`<= 0` short-circuits the drain) is
            // sign-bit-blind. A guard rewritten in terms of the sign bit
            // (Math.sign, 1/value < 0, Object.is) would reject it and break
            // this case.
            const resolved = ShutdownConfigResolver.resolve({ httpDrainTimeoutMs: -0, timeoutMs: 2_000 });

            expect(resolved.httpDrainTimeoutMs).toBe(-0);
        });

        test("the largest ceiling the watchdog can arm — 2147483647 — is accepted, pinning the bound as inclusive", () => {
            const resolved = ShutdownConfigResolver.resolve({ httpDrainTimeoutMs: 0, timeoutMs: 2_147_483_647 });

            expect(resolved.timeoutMs).toBe(2_147_483_647);
        });
    });

    describe("malformed httpDrainTimeoutMs fails loud", () => {
        test("a negative window is rejected, naming the key and the non-negative requirement", () => {
            const error = captureRejection({ httpDrainTimeoutMs: -1 });

            expect(error.message).toContain("'app.shutdown.httpDrainTimeoutMs'");
            expect(error.message).toContain("a non-negative safe integer of milliseconds");
            expect(error.message).toContain("received -1");
        });

        test("a fractional window is rejected — milliseconds are counted in whole integers", () => {
            const error = captureRejection({ httpDrainTimeoutMs: 1.5 });

            expect(error.message).toContain("'app.shutdown.httpDrainTimeoutMs'");
            expect(error.message).toContain("received 1.5");
        });

        test("2^53 is rejected — the bound is the SAFE-integer range, which Number.isInteger alone would wave through", () => {
            const error = captureRejection({ httpDrainTimeoutMs: 2 ** 53 });

            expect(error.message).toContain("'app.shutdown.httpDrainTimeoutMs'");
            expect(error.message).toContain("safe integer");
        });

        test("1e21 is rejected — a magnitude that stringifies to exponential notation never reaches a timer intact", () => {
            const error = captureRejection({ httpDrainTimeoutMs: 1e21 });

            expect(error.message).toContain("'app.shutdown.httpDrainTimeoutMs'");
        });

        test("NaN is rejected — an unparseable arithmetic result must not become a drain window", () => {
            const error = captureRejection({ httpDrainTimeoutMs: Number.NaN });

            expect(error.message).toContain("'app.shutdown.httpDrainTimeoutMs'");
            expect(error.message).toContain("received NaN");
        });

        test("Infinity is rejected — an unbounded window is not a window", () => {
            const error = captureRejection({ httpDrainTimeoutMs: Number.POSITIVE_INFINITY });

            expect(error.message).toContain("'app.shutdown.httpDrainTimeoutMs'");
            expect(error.message).toContain("received Infinity");
        });

        test("a numeric STRING is rejected — the value must be a number, not something that merely looks like one", () => {
            const error = captureRejection({ httpDrainTimeoutMs: "5000" as unknown as number });

            expect(error.message).toContain("'app.shutdown.httpDrainTimeoutMs'");
            expect(error.message).toContain("received 5000");
        });

        test("a boolean is rejected — true must not coerce into a 1ms window", () => {
            const error = captureRejection({ httpDrainTimeoutMs: true as unknown as number });

            expect(error.message).toContain("'app.shutdown.httpDrainTimeoutMs'");
            expect(error.message).toContain("received true");
        });

        test("null is rejected rather than treated as 'absent' — only an undefined key falls back to the default", () => {
            const error = captureRejection({ httpDrainTimeoutMs: null as unknown as number });

            expect(error.message).toContain("'app.shutdown.httpDrainTimeoutMs'");
            expect(error.message).toContain("received null");
        });
    });

    describe("malformed timeoutMs fails loud", () => {
        test("zero is rejected for the overall ceiling — unlike the drain window, this key has a minimum of 1", () => {
            const error = captureRejection({ timeoutMs: 0 });

            expect(error.message).toContain("'app.shutdown.timeoutMs'");
            expect(error.message).toContain("a positive safe integer of milliseconds");
            expect(error.message).toContain("received 0");
        });

        test("a negative ceiling is rejected, naming the key and the positive requirement", () => {
            const error = captureRejection({ timeoutMs: -5 });

            expect(error.message).toContain("'app.shutdown.timeoutMs'");
            expect(error.message).toContain("received -5");
        });

        test("a fractional ceiling is rejected — the watchdog budget is a whole count of milliseconds", () => {
            const error = captureRejection({ timeoutMs: 0.5 });

            expect(error.message).toContain("'app.shutdown.timeoutMs'");
            expect(error.message).toContain("received 0.5");
        });

        test("negative zero is rejected for the ceiling — it is not positive, and the message reports it as 0", () => {
            const error = captureRejection({ timeoutMs: -0 });

            expect(error.message).toContain("'app.shutdown.timeoutMs'");
            expect(error.message).toContain("received 0");
        });

        test("a ceiling above the 32-bit setTimeout limit is rejected rather than silently clamped to a 1ms watchdog", () => {
            const error = captureRejection({ timeoutMs: 2_147_483_648 });

            expect(error.message).toContain("'app.shutdown.timeoutMs'");
            expect(error.message).toContain("no greater than 2147483647");
        });
    });

    describe("the reported key and requirement identify which timing was rejected", () => {
        test("the same malformed value produces a DIFFERENT message per key — each names its own key and its own minimum", () => {
            const drainMessage = captureRejection({ httpDrainTimeoutMs: -7 }).message;
            const ceilingMessage = captureRejection({ timeoutMs: -7 }).message;

            expect(drainMessage).not.toBe(ceilingMessage);
            expect(drainMessage).toContain("'app.shutdown.httpDrainTimeoutMs'");
            expect(drainMessage).toContain("non-negative");
            expect(ceilingMessage).toContain("'app.shutdown.timeoutMs'");
            expect(ceilingMessage).toContain("positive");
            expect(ceilingMessage).toContain("no greater than 2147483647");
        });

        test("when BOTH timings are malformed the drain window is named — it is validated first", () => {
            const error = captureRejection({ httpDrainTimeoutMs: -1, timeoutMs: -1 });

            expect(error.message).toContain("'app.shutdown.httpDrainTimeoutMs'");
            expect(error.message).not.toContain("'app.shutdown.timeoutMs'");
        });

        test("the message points at config/app.ts and the APP_SHUTDOWN_* env vars, so the operator knows where to fix it", () => {
            const error = captureRejection({ timeoutMs: -1 });

            expect(error.message).toContain("config/app.ts");
            expect(error.message).toContain("APP_SHUTDOWN_");
        });
    });

    describe("a drain window above the overall ceiling is coherent but suspicious", () => {
        test("resolves successfully and warns on the Application channel, naming both values", async () => {
            const { transport: capturingTransport, restore: restoreLogger } = installCapturingLogger();

            try
            {
                const resolved = ShutdownConfigResolver.resolve({ httpDrainTimeoutMs: 5_000, timeoutMs: 2_000 });
                await flushTestLogger();

                // Both values are well-formed, so nothing is rejected — the
                // watchdog would simply cut the drain short, and the warning
                // is what tells the operator.
                expect(resolved.httpDrainTimeoutMs).toBe(5_000);
                expect(resolved.timeoutMs).toBe(2_000);

                expect(countCeilingWarnings(capturingTransport)).toBe(1);

                const warningRecord = capturingTransport.records().find(
                    (record) => record.message.includes("exceeds the overall")
                );
                expect(warningRecord?.message).toContain("'app.shutdown.httpDrainTimeoutMs' (5000ms)");
                expect(warningRecord?.message).toContain("'app.shutdown.timeoutMs' (2000ms)");
            }
            finally
            {
                restoreLogger();
            }
        });

        test("the drain window carries NO 32-bit ceiling of its own — a value above the setTimeout limit still resolves (and warns, since every legal ceiling is below it)", async () => {
            // The drain value is compared against a deadline rather than
            // armed as one timer, so the 32-bit bound does not apply to it;
            // the overall ceiling bounds it in practice.
            const { transport: capturingTransport, restore: restoreLogger } = installCapturingLogger();

            try
            {
                const resolved = ShutdownConfigResolver.resolve({ httpDrainTimeoutMs: 2_147_483_648 });
                await flushTestLogger();

                expect(resolved.httpDrainTimeoutMs).toBe(2_147_483_648);
                expect(countCeilingWarnings(capturingTransport)).toBe(1);
            }
            finally
            {
                restoreLogger();
            }
        });

        test("a drain window EQUAL to the ceiling does not warn — the comparison is strictly greater-than", async () => {
            const { transport: capturingTransport, restore: restoreLogger } = installCapturingLogger();

            try
            {
                const resolved = ShutdownConfigResolver.resolve({ httpDrainTimeoutMs: 2_000, timeoutMs: 2_000 });
                await flushTestLogger();

                expect(resolved.httpDrainTimeoutMs).toBe(2_000);
                expect(countCeilingWarnings(capturingTransport)).toBe(0);
            }
            finally
            {
                restoreLogger();
            }
        });

        test("a drain window inside the ceiling does not warn", async () => {
            const { transport: capturingTransport, restore: restoreLogger } = installCapturingLogger();

            try
            {
                ShutdownConfigResolver.resolve({ httpDrainTimeoutMs: 1_000, timeoutMs: 30_000 });
                await flushTestLogger();

                expect(countCeilingWarnings(capturingTransport)).toBe(0);
            }
            finally
            {
                restoreLogger();
            }
        });
    });
});
