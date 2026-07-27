import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";
import { EnvValidationError } from "@voltis/modules/Config/Env/EnvValidationError";
import { getGlobalLogger } from "@voltis/modules/Logging/GlobalLoggerAccessor";
import { InvalidShutdownTimeoutError } from "@voltis/modules/System/Config/InvalidShutdownTimeoutError";
import { Application } from "@voltis/modules/System/main";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureFixtureComposer } from "../Support/FeatureFixtureComposer";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";

/**
 * Assembled-surface coverage of the `app.shutdown` timings — the concerns
 * only a real `Application.boot()` can prove. The value-domain validation
 * matrix (defaults, bounds, every malformed shape) is unit-tier work and
 * lives with the resolver in
 * `src/modules/System/tests/Unit/ShutdownConfigResolver.test.ts`; this file
 * keeps what crosses layers: the boot smoke over a composed app, the
 * drain-exceeds-ceiling warning reaching the console transport, and which
 * boot layer (env schema vs shutdown validator) rejects an env-supplied
 * value.
 */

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
 * Write a throwaway app whose `shutdown` block reads the two
 * `APP_SHUTDOWN_*` env vars, mirroring the shape `create-voltis` scaffolds
 * into a real app's `config/app.ts`. Used to prove which layer rejects a
 * bad env value: the env schema's type coercion, or the shutdown validator.
 * The app deliberately carries `config/app.ts` alone, so a boot that gets
 * past both layers stops at the next required-config gate.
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

/**
 * Absolute path to a committed override file. Override files are real,
 * type-checked `.ts` modules — the composer copies one over the base app's
 * corresponding config file, so a scenario commits ONE file rather than a
 * whole duplicated app.
 */
function overridePath(fileName: string): string
{
    return fileURLToPath(new URL(`../fixtures/shutdown-config/overrides/${fileName}`, import.meta.url));
}

/**
 * Compose a COMPLETE bootable app from the shared `minimal-app` base,
 * taking its `config/app.ts` from a committed override file. Used by the
 * cases that boot all the way through — as opposed to the env-driven temp
 * app above, which deliberately stops at whichever layer rejects it.
 */
async function composeAppFromOverride(
    appConfigFileName: string,
    extraOverrides: Readonly<Record<string, { readonly copyFrom: string }>> = {}
): Promise<string>
{
    return FeatureFixtureComposer.compose("minimal-app", {
        "config/app.ts": { copyFrom: overridePath(appConfigFileName) },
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
            // The fixture carries no `shutdown` key. The resolved default
            // VALUES are pinned at unit tier against the resolver; what only
            // this assembled boot can show is that the absent block really is
            // absent from the config tree and the boot still completed with
            // nothing failing loud.
            const featureApp = await FeatureApp.boot(await composeAppFromOverride("app-defaults-absent.ts"));

            expect(featureApp.app.config<unknown>("app.shutdown")).toBeUndefined();
            expect(featureApp.app.config<number>("app.port")).toBe(0);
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
                await composeAppFromOverride("app-drain-exceeds-timeout.ts", {
                    "config/logging.ts": { copyFrom: overridePath("logging-console.ts") },
                })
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
