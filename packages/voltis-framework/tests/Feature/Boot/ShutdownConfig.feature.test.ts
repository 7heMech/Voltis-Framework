import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";
import { EnvValidationError } from "@voltis/modules/Config/Env/EnvValidationError";
import { LoggingConfigMissingError } from "@voltis/modules/Logging/Config/LoggingConfigMissingError";
import { getGlobalLogger } from "@voltis/modules/Logging/GlobalLoggerAccessor";
import { InvalidShutdownTimeoutError } from "@voltis/modules/System/Config/InvalidShutdownTimeoutError";
import { Application } from "@voltis/modules/System/main";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureFixtureComposer } from "../Support/FeatureFixtureComposer";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";

// Env vars the env-driven cases below set. They are snapshotted, cleared
// before each test and restored after, so a value one test sets can never
// bleed into the next.
const SCOPED_ENV_VAR_NAMES = [
    "APP_SHUTDOWN_HTTP_DRAIN_TIMEOUT_MS",
    "APP_SHUTDOWN_TIMEOUT_MS",
] as const;

// Absolute path to the framework's `env()` helper. A generated app lives
// outside the package, so it cannot use the `@voltis/*` tsconfig alias —
// an absolute specifier resolves without one. (The helper's own imports
// still resolve against the package tsconfig, because that is the file
// doing the importing.)
const ENV_HELPER_MODULE_PATH = fileURLToPath(
    new URL("../../../src/modules/Config/Helpers/env.ts", import.meta.url)
);

const BOOT_DID_NOT_THROW = Symbol("boot-did-not-throw");

const temporaryAppRoots: string[] = [];

let capturedConsoleLines: string[] = [];
let restoreConsoleSpies: (() => void) | null = null;

async function writeFixtureFile(absolutePath: string, contents: string): Promise<void>
{
    await mkdir(dirname(absolutePath), { recursive: true });
    await writeFile(absolutePath, contents, "utf-8");
}

/**
 * Write a throwaway app whose `config/app.ts` carries `shutdownBlockSource`
 * verbatim, and return its base path.
 *
 * Each call gets its OWN temp directory because Bun caches a dynamically
 * imported config file per absolute path: booting one directory twice
 * would replay the first boot's `config/app.ts` values, so a committed
 * fixture cannot express a matrix of malformed timings. A generated app
 * gives every permutation a fresh path — and lets the value under test sit
 * in the test that asserts on it rather than in a distant fixture folder.
 *
 * The app deliberately carries `config/app.ts` alone. `resolveShutdownConfig()`
 * runs immediately after the `app.hostname` / `app.port` check and before any
 * other config file is read, which makes the boot outcome a precise two-way
 * signal:
 *
 *   - `InvalidShutdownTimeoutError` — the shutdown validator rejected the block.
 *   - `LoggingConfigMissingError`   — the validator ACCEPTED the block and boot
 *                                     moved on to the next required-config gate.
 */
async function createTemporaryAppWithShutdownBlock(shutdownBlockSource: string): Promise<string>
{
    const applicationRoot = await mkdtemp(joinPath(tmpdir(), "voltis-shutdown-config-"));
    temporaryAppRoots.push(applicationRoot);

    await writeFixtureFile(
        joinPath(applicationRoot, "config", "app.ts"),
        `export const appConfig = {
    hostname: "127.0.0.1",
    port: 0,
    shutdown: ${shutdownBlockSource},
};
`
    );

    return applicationRoot;
}

/**
 * Write a throwaway app whose `shutdown` block reads the two
 * `APP_SHUTDOWN_*` env vars, mirroring the shape `create-voltis` scaffolds
 * into a real app's `config/app.ts`. Used to prove which layer rejects a
 * bad env value: the env schema's type coercion, or the shutdown validator.
 */
async function createTemporaryEnvDrivenApp(): Promise<string>
{
    const applicationRoot = await mkdtemp(joinPath(tmpdir(), "voltis-shutdown-config-env-"));
    temporaryAppRoots.push(applicationRoot);

    await writeFixtureFile(
        joinPath(applicationRoot, "env.schema.ts"),
        `export const envSchema = {
    APP_SHUTDOWN_HTTP_DRAIN_TIMEOUT_MS: { type: "number", default: 10000 },
    APP_SHUTDOWN_TIMEOUT_MS: { type: "number", default: 30000 },
};
`
    );

    await writeFixtureFile(
        joinPath(applicationRoot, "config", "app.ts"),
        `import { env } from ${JSON.stringify(ENV_HELPER_MODULE_PATH)};

export const appConfig = {
    hostname: "127.0.0.1",
    port: 0,
    shutdown: {
        httpDrainTimeoutMs: env("APP_SHUTDOWN_HTTP_DRAIN_TIMEOUT_MS", 10000),
        timeoutMs: env("APP_SHUTDOWN_TIMEOUT_MS", 30000),
    },
};
`
    );

    return applicationRoot;
}

async function captureBootError(applicationBasePath: string): Promise<unknown>
{
    let capturedError: unknown = BOOT_DID_NOT_THROW;

    try
    {
        await new Application({ basePath: applicationBasePath }).boot();
    }
    catch (error)
    {
        capturedError = error;
    }

    // A failed boot leaves records in the logger's async queue. Draining
    // them here keeps every line inside the console capture installed for
    // this test, rather than leaking into the suite's output once the spies
    // are restored.
    await getGlobalLogger().flush();

    return capturedError;
}

async function captureBootErrorForShutdownBlock(shutdownBlockSource: string): Promise<unknown>
{
    return captureBootError(await createTemporaryAppWithShutdownBlock(shutdownBlockSource));
}

/**
 * Compose a COMPLETE bootable app from the shared `minimal-app` base, varying
 * only `config/app.ts`'s `shutdown` block. Used by the cases that boot all the
 * way through and read resolved values back out — as opposed to the partial
 * temp apps above, which stop at the next required-config gate on purpose.
 *
 * Composing rather than committing a folder per scenario keeps the one line
 * that differs visible here, instead of buried in an otherwise-identical copy
 * of eight config files.
 */
/**
 * The logging config a scenario needs when it asserts on a boot-time log
 * line. The shared base routes to the `null` transport (no I/O), so a test
 * reading console output must opt in — JSON format keeps the record free of
 * terminal colour codes so substring assertions stay exact, and the `warn`
 * floor keeps the rest of the boot narrative out of the capture.
 */
const CONSOLE_LOGGING_OVERRIDE: Readonly<Record<string, string>> = {
    "config/logging.ts": `import type { LoggingConfigShape } from "@voltis/modules/Logging/Config/LoggingConfig";

export const loggingConfig: LoggingConfigShape = {
    level: "warn",
    default: "app",
    channels: [{ name: "app" }],
    transports: [{ driver: "console", format: "json" }],
};
`,
};

async function composeAppWithShutdownBlock(
    shutdownBlockSource: string,
    extraOverrides: Readonly<Record<string, string>> = {}
): Promise<string>
{
    // An empty source composes an app with NO `shutdown` key at all — the
    // distinct case from a present-but-empty block, and the one that proves
    // the framework defaults apply silently.
    const shutdownEntry = shutdownBlockSource === ""
        ? ""
        : `\n    shutdown: ${shutdownBlockSource},`;

    // Literals rather than `env()` reads: this app's identity is fixed by the
    // scenario, and the composer already gives every call a fresh path so
    // nothing is frozen by Bun's per-path module cache.
    return FeatureFixtureComposer.compose("minimal-app", {
        "config/app.ts": `export const appConfig = {
    name: "ShutdownConfigFixtureApp",
    url: "http://127.0.0.1",
    hostname: "127.0.0.1",
    port: 0,
    key: "base64:JH/wAIkOeWJU69NBrV3wz3O+vVrsvttkjGK5XtMVrLw=",
    previousKeys: "",${shutdownEntry}
};
`,
        ...extraOverrides,
    });
}

function readErrorMessage(error: unknown): string
{
    return error instanceof Error ? error.message : String(error);
}

describe("Application boot — app.shutdown timings (feature)", () => {
    // Reset every framework global a boot mutates and shut down any app
    // booted through FeatureApp, so no booted app, config tree, or env value
    // bleeds between scenarios.
    FeatureTestHarness.installIsolation({ envVars: SCOPED_ENV_VAR_NAMES });

    beforeEach(() => {
        capturedConsoleLines = [];

        // The Phase 1 bootstrap logger and the FatalBootErrorReporter banner
        // both write to the console. They are captured rather than merely
        // silenced so the drain-exceeds-ceiling case can assert on the
        // warning the boot emits — and BOTH streams are captured because the
        // console transport sends WARN and above to stderr (console.error)
        // and everything below it to stdout (console.log).
        const consoleLogSpy = spyOn(console, "log").mockImplementation((...loggedArguments: unknown[]) => {
            capturedConsoleLines.push(loggedArguments.map(String).join(" "));
        });
        const consoleErrorSpy = spyOn(console, "error").mockImplementation((...loggedArguments: unknown[]) => {
            capturedConsoleLines.push(loggedArguments.map(String).join(" "));
        });

        restoreConsoleSpies = function restoreBothConsoleSpies(): void
        {
            consoleLogSpy.mockRestore();
            consoleErrorSpy.mockRestore();
        };
    });

    afterEach(async () => {
        restoreConsoleSpies?.();
        restoreConsoleSpies = null;

        const rootsToRemove = temporaryAppRoots.splice(0, temporaryAppRoots.length);

        for (const applicationRoot of rootsToRemove)
        {
            await rm(applicationRoot, { recursive: true, force: true });
        }
    });

    describe("the app.shutdown block is optional", () => {
        test("an app with no app.shutdown block at all boots cleanly — the framework defaults apply and nothing fails loud", async () => {
            // The fixture carries no `shutdown` key, so the resolved timings
            // come entirely from DEFAULT_HTTP_DRAIN_TIMEOUT_MS /
            // DEFAULT_SHUTDOWN_TIMEOUT_MS. Those resolved values are private
            // to the shutdown coordinator and not observable from outside a
            // timed-out run, so this asserts only what a black-box caller can
            // honestly see: the block really is absent from the config tree,
            // and boot still completed.
            const featureApp = await FeatureApp.boot(await composeAppWithShutdownBlock(""));

            expect(featureApp.app.config<unknown>("app.shutdown")).toBeUndefined();
            expect(featureApp.app.config<number>("app.port")).toBe(0);
        });

        test("an empty block is valid — `shutdown: {}` names neither key, so both fall back to their framework defaults", async () => {
            // Reaching the next required-config gate (LoggingConfigMissingError)
            // is the signal that the shutdown validator accepted the block —
            // see the helper's contract above.
            const error = await captureBootErrorForShutdownBlock(`{}`);

            expect(error).toBeInstanceOf(LoggingConfigMissingError);
        });

        test("a null block is treated exactly like an absent one — both timings fall back to their framework defaults", async () => {
            // `get("app.shutdown", undefined) ?? {}` folds null into the
            // absent case. Worth pinning because it is the one place a null
            // is tolerated: a null value on either INDIVIDUAL key is rejected
            // (see the malformed-value groups below).
            const error = await captureBootErrorForShutdownBlock(`null`);

            expect(error).toBeInstanceOf(LoggingConfigMissingError);
        });

        test("a partial block is valid — supplying only timeoutMs leaves httpDrainTimeoutMs on its framework default", async () => {
            // Pins the per-key `configuredValue === undefined` fallback: a
            // block that names one key must not make the other key's absence
            // an error. LoggingConfigMissingError is the next required-config
            // gate after the shutdown validator, so reaching it proves the
            // block was accepted rather than rejected.
            const error = await captureBootErrorForShutdownBlock(`{ timeoutMs: 5_000 }`);

            expect(error).toBeInstanceOf(LoggingConfigMissingError);
        });
    });

    describe("valid explicit timings", () => {
        test("httpDrainTimeoutMs: 0 (the documented no-grace-window mode) boots cleanly alongside an explicit ceiling", async () => {
            const featureApp = await FeatureApp.boot(await composeAppWithShutdownBlock("{ httpDrainTimeoutMs: 0, timeoutMs: 2_000 }"));

            expect(featureApp.app.config<number>("app.shutdown.httpDrainTimeoutMs")).toBe(0);
            expect(featureApp.app.config<number>("app.shutdown.timeoutMs")).toBe(2_000);
        });

        test("timeoutMs: 1 is accepted — the smallest legal overall ceiling sits exactly on the boundary", async () => {
            // The boundary partner of the `timeoutMs: 0` rejection below:
            // one millisecond lower fails, so this case pins that the
            // minimum is inclusive rather than off by one.
            const error = await captureBootErrorForShutdownBlock(`{ timeoutMs: 1 }`);

            expect(error).toBeInstanceOf(LoggingConfigMissingError);
        });

        test("negative zero is accepted for httpDrainTimeoutMs — it is the zero window, not a negative value", async () => {
            // -0 passes Number.isSafeInteger and `-0 < 0` is false, so the
            // window is simply zero. A guard rewritten in terms of the sign
            // bit (Math.sign, 1/value < 0, Object.is) would reject it and
            // break this case.
            const error = await captureBootErrorForShutdownBlock(`{ httpDrainTimeoutMs: -0 }`);

            expect(error).toBeInstanceOf(LoggingConfigMissingError);
        });
    });

    describe("httpDrainTimeoutMs above timeoutMs is coherent but suspicious", () => {
        test("boot SUCCEEDS and warns when the drain window exceeds the overall ceiling — the pairing is not a fail-loud case", async () => {
            // Both values are well-formed, so there is nothing to reject; the
            // watchdog would simply cut the drain short. The warning is what
            // tells the operator, and asserting on its text pins that the
            // comparison branch actually ran — a bare "boot succeeded" would
            // pass just as well with the comparison deleted.
            const featureApp = await FeatureApp.boot(
                await composeAppWithShutdownBlock(
                    "{ httpDrainTimeoutMs: 5_000, timeoutMs: 3_000 }",
                    CONSOLE_LOGGING_OVERRIDE
                )
            );

            // The warning is emitted before the configured transports are
            // wired, so drain the async log queue before reading what
            // actually reached the console.
            await getGlobalLogger().flush();

            expect(featureApp.app.config<number>("app.shutdown.httpDrainTimeoutMs")).toBe(5_000);
            expect(featureApp.app.config<number>("app.shutdown.timeoutMs")).toBe(3_000);

            const consoleOutput = capturedConsoleLines.join("\n");

            expect(consoleOutput).toContain("'app.shutdown.httpDrainTimeoutMs' (5000ms) exceeds the overall");
            expect(consoleOutput).toContain("'app.shutdown.timeoutMs' (3000ms)");
        });
    });

    describe("malformed app.shutdown.httpDrainTimeoutMs fails the boot loud", () => {
        // Every case asserts the exact error class AND a message fragment
        // only this key's validation emits ("non-negative", plus the key
        // name). "Boot threw" alone would also be true if the value tripped
        // the app.hostname / app.port check or a later config gate.

        test("a negative window is rejected, naming app.shutdown.httpDrainTimeoutMs and the non-negative requirement", async () => {
            const error = await captureBootErrorForShutdownBlock(`{ httpDrainTimeoutMs: -1 }`);

            expect(error).toBeInstanceOf(InvalidShutdownTimeoutError);
            expect(readErrorMessage(error)).toContain("'app.shutdown.httpDrainTimeoutMs'");
            expect(readErrorMessage(error)).toContain("non-negative safe integer of milliseconds");
            expect(readErrorMessage(error)).toContain("received -1");
        });

        test("a fractional window is rejected — milliseconds are counted in whole integers", async () => {
            const error = await captureBootErrorForShutdownBlock(`{ httpDrainTimeoutMs: 1.5 }`);

            expect(error).toBeInstanceOf(InvalidShutdownTimeoutError);
            expect(readErrorMessage(error)).toContain("'app.shutdown.httpDrainTimeoutMs'");
            expect(readErrorMessage(error)).toContain("received 1.5");
        });

        test("2^53 is rejected — the bound is the SAFE-integer range, which Number.isInteger alone would wave through", async () => {
            // Number.isInteger(2 ** 53) is true while Number.isSafeInteger is
            // false, so this value is the canary for the two being confused:
            // swap isSafeInteger for isInteger and only this case fails.
            const error = await captureBootErrorForShutdownBlock(`{ httpDrainTimeoutMs: 9007199254740992 }`);

            expect(error).toBeInstanceOf(InvalidShutdownTimeoutError);
            expect(readErrorMessage(error)).toContain("'app.shutdown.httpDrainTimeoutMs'");
            expect(readErrorMessage(error)).toContain("received 9007199254740992");
        });

        test("1e21 is rejected — a magnitude that stringifies to exponential notation never reaches a timer intact", async () => {
            const error = await captureBootErrorForShutdownBlock(`{ httpDrainTimeoutMs: 1e21 }`);

            expect(error).toBeInstanceOf(InvalidShutdownTimeoutError);
            expect(readErrorMessage(error)).toContain("'app.shutdown.httpDrainTimeoutMs'");
            expect(readErrorMessage(error)).toContain("received 1e+21");
        });

        test("NaN is rejected — an unparseable arithmetic result must not become a drain window", async () => {
            // A hand-computed config value (a subtraction, a Number(...) of a
            // missing setting) is the realistic route to NaN. It is neither
            // an integer nor comparable, so both guards must catch it.
            const error = await captureBootErrorForShutdownBlock(`{ httpDrainTimeoutMs: Number.NaN }`);

            expect(error).toBeInstanceOf(InvalidShutdownTimeoutError);
            expect(readErrorMessage(error)).toContain("'app.shutdown.httpDrainTimeoutMs'");
            expect(readErrorMessage(error)).toContain("received NaN");
        });

        test("Infinity is rejected — an unbounded window is not a window", async () => {
            const error = await captureBootErrorForShutdownBlock(
                `{ httpDrainTimeoutMs: Number.POSITIVE_INFINITY }`
            );

            expect(error).toBeInstanceOf(InvalidShutdownTimeoutError);
            expect(readErrorMessage(error)).toContain("'app.shutdown.httpDrainTimeoutMs'");
            expect(readErrorMessage(error)).toContain("received Infinity");
        });

        test("a numeric STRING is rejected — the value must be a number, not something that merely looks like one", async () => {
            // config/app.ts is plain TypeScript: a hand-edited or JSON-sourced
            // value can arrive as "5000" despite the declared type.
            const error = await captureBootErrorForShutdownBlock(`{ httpDrainTimeoutMs: "5000" }`);

            expect(error).toBeInstanceOf(InvalidShutdownTimeoutError);
            expect(readErrorMessage(error)).toContain("'app.shutdown.httpDrainTimeoutMs'");
            expect(readErrorMessage(error)).toContain("received 5000");
        });

        test("null is rejected rather than treated as 'absent' — only an undefined key falls back to the default", async () => {
            // The fallback is keyed on `undefined` alone. If null were folded
            // into it, a config file that explicitly blanks the key would
            // silently inherit the framework default instead of failing.
            const error = await captureBootErrorForShutdownBlock(`{ httpDrainTimeoutMs: null }`);

            expect(error).toBeInstanceOf(InvalidShutdownTimeoutError);
            expect(readErrorMessage(error)).toContain("'app.shutdown.httpDrainTimeoutMs'");
            expect(readErrorMessage(error)).toContain("received null");
        });
    });

    describe("malformed app.shutdown.timeoutMs fails the boot loud", () => {
        test("zero is rejected for the overall ceiling — unlike the drain window, this key has a minimum of 1", async () => {
            // The two keys deliberately differ: 0 is the drain's documented
            // no-grace-window mode, but a zero overall ceiling would abandon
            // the sequence before its first step. Only the timeoutMs branch
            // rejects it, so this case fails the moment the two minimums are
            // collapsed into one.
            const error = await captureBootErrorForShutdownBlock(`{ timeoutMs: 0 }`);

            expect(error).toBeInstanceOf(InvalidShutdownTimeoutError);
            expect(readErrorMessage(error)).toContain("'app.shutdown.timeoutMs'");
            expect(readErrorMessage(error)).toContain("positive safe integer of milliseconds");
            expect(readErrorMessage(error)).toContain("received 0");
        });

        test("a negative ceiling is rejected, naming app.shutdown.timeoutMs and the positive requirement", async () => {
            const error = await captureBootErrorForShutdownBlock(`{ timeoutMs: -5_000 }`);

            expect(error).toBeInstanceOf(InvalidShutdownTimeoutError);
            expect(readErrorMessage(error)).toContain("'app.shutdown.timeoutMs'");
            expect(readErrorMessage(error)).toContain("positive safe integer of milliseconds");
            expect(readErrorMessage(error)).toContain("received -5000");
        });

        test("a fractional ceiling is rejected — the watchdog budget is a whole count of milliseconds", async () => {
            const error = await captureBootErrorForShutdownBlock(`{ timeoutMs: 2.5 }`);

            expect(error).toBeInstanceOf(InvalidShutdownTimeoutError);
            expect(readErrorMessage(error)).toContain("'app.shutdown.timeoutMs'");
            expect(readErrorMessage(error)).toContain("received 2.5");
        });

        test("negative zero is rejected for the ceiling — it is not positive, and the message reports it as 0", async () => {
            // -0 sits on the other side of this key's boundary from the drain
            // window's: `-0 < 1` holds. String(-0) is "0", so the message
            // names the value the way JavaScript renders it.
            const error = await captureBootErrorForShutdownBlock(`{ timeoutMs: -0 }`);

            expect(error).toBeInstanceOf(InvalidShutdownTimeoutError);
            expect(readErrorMessage(error)).toContain("'app.shutdown.timeoutMs'");
            expect(readErrorMessage(error)).toContain("positive safe integer of milliseconds");
            expect(readErrorMessage(error)).toContain("received 0");
        });

        test("the largest ceiling the watchdog can arm — 2147483647 — is accepted, pinning the bound as inclusive", async () => {
            // The upper bound is mechanical, not a taste cap: `setTimeout` is
            // 32-bit, so this is the largest delay it can genuinely hold.
            // Exactly at the boundary must still boot — reaching the next
            // required-config gate is the signal the validator accepted it.
            const error = await captureBootErrorForShutdownBlock(`{ timeoutMs: 2147483647 }`);

            expect(error).toBeInstanceOf(LoggingConfigMissingError);
        });

        test("a ceiling above the 32-bit setTimeout limit is rejected rather than silently clamped to a 1ms watchdog", async () => {
            // Regression: a delay beyond 2^31-1 is clamped by the runtime to
            // 1ms, which fires the shutdown watchdog immediately — every
            // shutdown would report "timed-out" and exit 1. Boot-time
            // rejection turns that baffling runtime failure into a clear
            // config error naming the offending key.
            const error = await captureBootErrorForShutdownBlock(`{ timeoutMs: 2147483648 }`);

            expect(error).toBeInstanceOf(InvalidShutdownTimeoutError);
            expect(readErrorMessage(error)).toContain("'app.shutdown.timeoutMs'");
            expect(readErrorMessage(error)).toContain("no greater than 2147483647");
            expect(readErrorMessage(error)).toContain("received 2147483648");
        });

        test("the drain window carries NO such ceiling — a value above the 32-bit limit still boots", async () => {
            // The drain window is compared against a deadline rather than
            // armed as a single timer (its waits are capped at the poll
            // interval), so the 32-bit limit does not apply to it. Capping it
            // too would be an arbitrary limit rather than a mechanical one.
            const error = await captureBootErrorForShutdownBlock(
                `{ httpDrainTimeoutMs: 2147483648, timeoutMs: 30000 }`
            );

            expect(error).toBeInstanceOf(LoggingConfigMissingError);
        });
    });

    describe("the reported key and requirement identify which timing was rejected", () => {
        test("the same malformed value produces a DIFFERENT message per key — each names its own key and its own minimum", async () => {
            // Without this the two validations could share one generic
            // message and an operator would not know which value to fix.
            const drainError = await captureBootErrorForShutdownBlock(`{ httpDrainTimeoutMs: -1 }`);
            const timeoutError = await captureBootErrorForShutdownBlock(`{ timeoutMs: -1 }`);

            expect(drainError).toBeInstanceOf(InvalidShutdownTimeoutError);
            expect(timeoutError).toBeInstanceOf(InvalidShutdownTimeoutError);
            expect(readErrorMessage(drainError)).not.toBe(readErrorMessage(timeoutError));

            expect(readErrorMessage(drainError)).toContain("'app.shutdown.httpDrainTimeoutMs'");
            expect(readErrorMessage(drainError)).toContain("non-negative safe integer");
            expect(readErrorMessage(drainError)).not.toContain("'app.shutdown.timeoutMs'");

            expect(readErrorMessage(timeoutError)).toContain("'app.shutdown.timeoutMs'");
            expect(readErrorMessage(timeoutError)).toContain("positive safe integer");
            expect(readErrorMessage(timeoutError)).not.toContain("httpDrainTimeoutMs");
        });

        test("when BOTH timings are malformed the drain window is named — it is validated first", async () => {
            // Fail-loud boots surface one error, so the reported key must be
            // deterministic rather than whichever key the runtime happened to
            // enumerate first.
            const error = await captureBootErrorForShutdownBlock(
                `{ httpDrainTimeoutMs: -1, timeoutMs: -1 }`
            );

            expect(error).toBeInstanceOf(InvalidShutdownTimeoutError);
            expect(readErrorMessage(error)).toContain("'app.shutdown.httpDrainTimeoutMs'");
        });

        test("the message points at config/app.ts and the APP_SHUTDOWN_* env vars, so the operator knows where to fix it", async () => {
            const error = await captureBootErrorForShutdownBlock(`{ timeoutMs: -1 }`);

            expect(error).toBeInstanceOf(InvalidShutdownTimeoutError);
            expect(readErrorMessage(error)).toContain("config/app.ts");
            expect(readErrorMessage(error)).toContain("APP_SHUTDOWN_");
        });
    });

    describe("env-supplied timings — which layer rejects what", () => {
        test("a negative env value passes env coercion and is then rejected by the shutdown validator", async () => {
            // The env schema types APP_SHUTDOWN_* as numbers, and "-1" is a
            // perfectly good number — so the sign is nobody's problem until
            // the shutdown validator sees it. Pinning InvalidShutdownTimeoutError
            // (not EnvValidationError) proves the env-var route reaches this
            // validator rather than being filtered out upstream.
            const applicationRoot = await createTemporaryEnvDrivenApp();

            Bun.env.APP_SHUTDOWN_HTTP_DRAIN_TIMEOUT_MS = "-1";

            const error = await captureBootError(applicationRoot);

            expect(error).toBeInstanceOf(InvalidShutdownTimeoutError);
            expect(readErrorMessage(error)).toContain("'app.shutdown.httpDrainTimeoutMs'");
            expect(readErrorMessage(error)).toContain("received -1");
        });

        test("a non-numeric env value is rejected by the env SCHEMA, before the shutdown validator is reached", async () => {
            // The layer boundary: "not a number at all" is the schema's
            // rejection, so an operator gets the env-var diagnosis rather
            // than a config-key one. Asserting the class both ways keeps the
            // two layers from quietly swapping responsibilities.
            const applicationRoot = await createTemporaryEnvDrivenApp();

            Bun.env.APP_SHUTDOWN_TIMEOUT_MS = "thirty-seconds";

            const error = await captureBootError(applicationRoot);

            expect(error).toBeInstanceOf(EnvValidationError);
            expect(error).not.toBeInstanceOf(InvalidShutdownTimeoutError);
            expect(readErrorMessage(error)).toContain("APP_SHUTDOWN_TIMEOUT_MS");
        });

        test("'Infinity' in an env var never becomes an unbounded watchdog budget — the env schema rejects it before config/app.ts is evaluated", async () => {
            // `Number("Infinity")` is a perfectly good number, so a coercion
            // written as a bare Number(...) cast would hand the shutdown
            // validator an infinite budget. The schema's decimal-digits +
            // finiteness check is what stops it, and this pins that the
            // shutdown env vars are covered by it.
            const applicationRoot = await createTemporaryEnvDrivenApp();

            Bun.env.APP_SHUTDOWN_TIMEOUT_MS = "Infinity";

            const error = await captureBootError(applicationRoot);

            expect(error).toBeInstanceOf(EnvValidationError);
            expect(readErrorMessage(error)).toContain("APP_SHUTDOWN_TIMEOUT_MS");
            expect(readErrorMessage(error)).toContain("expected a decimal number");
        });
    });
});
