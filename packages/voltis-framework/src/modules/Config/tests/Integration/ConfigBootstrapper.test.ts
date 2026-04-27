import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { ConfigBootstrapper } from "@voltis/modules/Config/ConfigBootstrapper";
import { ConfigRepository } from "@voltis/modules/Config/ConfigRepository";
import { EnvAccessError } from "@voltis/modules/Config/EnvAccessError";
import { EnvValidationError } from "@voltis/modules/Config/Env/EnvValidationError";
import { env } from "@voltis/modules/Config/Helpers/env";
import {
    getGlobalConfigRepository,
    isCurrentlyLoadingConfigFiles,
} from "@voltis/modules/Config/GlobalConfigAccessor";
import { clearGlobalConfigState } from "@voltis/modules/Testing/Internal/Config/ConfigTestHelpers";

function fixturePath(relative: string): string
{
    return fileURLToPath(new URL(`../fixtures/bootstrapper/${relative}`, import.meta.url));
}

const SCOPED_ENV_VAR_NAMES = [
    "APP_NAME",
    "APP_PORT",
    "APP_DEBUG",
    "APP_ENV",
    "DB_CONNECTION",
    "DB_HOST",
    "BOOTSTRAPPER_FIXTURE_REQUIRED",
] as const;

describe("ConfigBootstrapper (integration)", () => {
    let originalEnv: Record<string, string | undefined>;

    beforeEach(() => {
        originalEnv = {};
        // Snapshot and clear every env variable the fixtures look at. Tests set
        // them explicitly where needed so each case is deterministic.
        for (const variableName of SCOPED_ENV_VAR_NAMES)
        {
            originalEnv[variableName] = Bun.env[variableName];
            delete Bun.env[variableName];
        }

        clearGlobalConfigState();
    });

    afterEach(() => {
        for (const variableName of SCOPED_ENV_VAR_NAMES)
        {
            const restored = originalEnv[variableName];
            if (restored === undefined)
            {
                delete Bun.env[variableName];
                continue;
            }
            Bun.env[variableName] = restored;
        }

        clearGlobalConfigState();
    });

    describe("full happy-path flow", () => {
        test("loads env.schema.ts, validates Bun.env, loads config/*.ts, and registers all of it on one ConfigRepository", async () => {
            Bun.env.APP_PORT = "8080";
            Bun.env.APP_DEBUG = "true";

            const bootstrapper = new ConfigBootstrapper();
            const repository = await bootstrapper.bootstrap(fixturePath("full-app"));

            expect(repository).toBeInstanceOf(ConfigRepository);
            expect(repository.get<string>("env.APP_NAME")).toBe("BootstrapFixture");
            expect(repository.get<number>("env.APP_PORT")).toBe(8080);
            expect(repository.get<boolean>("env.APP_DEBUG")).toBe(true);
            expect(repository.get<number>("app.port")).toBe(8080);
            expect(repository.get<boolean>("app.debug")).toBe(true);
            expect(repository.get<string>("database.default")).toBe("postgres");
            expect(repository.get<string>("database.connections.postgres.host")).toBe("localhost");
        });

        test("binds the resulting ConfigRepository as the process-global one so config() works immediately after bootstrap", async () => {
            const bootstrapper = new ConfigBootstrapper();

            const repository = await bootstrapper.bootstrap(fixturePath("full-app"));

            expect(getGlobalConfigRepository()).toBe(repository);
        });

        test("registers the validated env under the 'env' namespace so config('env.VAR') resolves", async () => {
            // The plan explicitly calls out config('env.APP_PORT') as an alternative path
            // to raw env access. This test pins that behaviour.
            Bun.env.APP_ENV = "production";

            const bootstrapper = new ConfigBootstrapper();
            const repository = await bootstrapper.bootstrap(fixturePath("full-app"));

            expect(repository.get<string>("env.APP_ENV")).toBe("production");
        });
    });

    describe("phase-flag lifecycle (env() enforcement)", () => {
        test("leaves the config-loading phase flag OFF once bootstrap completes (env() is no longer callable at runtime)", async () => {
            const bootstrapper = new ConfigBootstrapper();

            await bootstrapper.bootstrap(fixturePath("full-app"));

            expect(isCurrentlyLoadingConfigFiles()).toBe(false);
        });

        test("leaves the phase flag OFF after a validation failure too (no leaking 'env() is legal' state on error paths)", async () => {
            // If a fixture's env.schema.ts throws during validation, the bootstrapper
            // must still clean up the phase flag — otherwise a later test-run could
            // observe phase=true with no repository bound.
            const bootstrapper = new ConfigBootstrapper();

            try
            {
                await bootstrapper.bootstrap(fixturePath("invalid-env"));
            }
            catch
            {
                // expected
            }

            expect(isCurrentlyLoadingConfigFiles()).toBe(false);
        });

        test("env() used OUTSIDE the bootstrap window throws EnvAccessError even after a successful bootstrap", async () => {
            const bootstrapper = new ConfigBootstrapper();
            await bootstrapper.bootstrap(fixturePath("full-app"));

            expect(() => env("APP_PORT")).toThrow(EnvAccessError);
        });
    });

    describe("missing env.schema.ts", () => {
        test("succeeds with an empty validated env when env.schema.ts is not present", async () => {
            // Tiny apps may skip env.schema.ts entirely. The bootstrapper should still
            // load static config files and leave config('env') resolvable (empty object).
            const bootstrapper = new ConfigBootstrapper();

            const repository = await bootstrapper.bootstrap(fixturePath("no-schema"));

            expect(repository.get<Record<string, unknown>>("env")).toEqual({});
            expect(repository.get<string>("static.feature")).toBe("enabled");
        });
    });

    describe("env validation failures", () => {
        test("throws EnvValidationError (not a generic Error) when a required env var is missing", async () => {
            const bootstrapper = new ConfigBootstrapper();

            await expect(bootstrapper.bootstrap(fixturePath("invalid-env"))).rejects.toBeInstanceOf(
                EnvValidationError
            );
        });

        test("surfaces the missing variable name in the thrown error so developers can fix .env in one pass", async () => {
            const bootstrapper = new ConfigBootstrapper();

            try
            {
                await bootstrapper.bootstrap(fixturePath("invalid-env"));
                throw new Error("bootstrap should have thrown");
            }
            catch (error: unknown)
            {
                expect(error).toBeInstanceOf(EnvValidationError);
                const envError = error as EnvValidationError;
                expect(envError.issues[0]?.variableName).toBe("BOOTSTRAPPER_FIXTURE_REQUIRED");
            }
        });

        test("aborts before loading any config/*.ts file so partial state never leaks into the repository", async () => {
            // The phase order is env-first-then-config. If env validation fails, no config
            // file should run — not even static ones. This guards against partial boots.
            const bootstrapper = new ConfigBootstrapper();

            try
            {
                await bootstrapper.bootstrap(fixturePath("invalid-env"));
            }
            catch
            {
                // expected
            }

            expect(() => getGlobalConfigRepository()).toThrow(/bootstrapping/);
        });
    });
});
