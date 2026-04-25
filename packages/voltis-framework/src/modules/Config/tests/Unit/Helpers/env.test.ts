import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { env } from "@voltis/modules/Config/Helpers/env";
import { EnvAccessError } from "@voltis/modules/Config/EnvAccessError";
import {
    clearGlobalConfigState,
    installTestValidatedEnv,
    withConfigLoadingPhase,
} from "@voltis/modules/Testing/Internal/Config/ConfigTestHelpers";

describe("env() helper", () => {
    afterEach(() => {
        clearGlobalConfigState();
    });

    describe("phase guard (security/correctness boundary)", () => {
        test("throws EnvAccessError when called OUTSIDE the config-loading phase, even if validated env is set", () => {
            // This is the guard that enforces "env() only in config/*.ts" at runtime.
            // Calling env() from domain code or a request handler would hit this branch.
            installTestValidatedEnv({ APP_PORT: 3000 });

            expect(() => env("APP_PORT")).toThrow(EnvAccessError);
        });

        test("surfaces the offending variable name in the thrown error for debuggability", () => {
            installTestValidatedEnv({ APP_PORT: 3000 });

            try
            {
                env("DATABASE_URL");
                throw new Error("env() should have thrown");
            }
            catch (error: unknown)
            {
                expect(error).toBeInstanceOf(EnvAccessError);
                expect((error as EnvAccessError).variableName).toBe("DATABASE_URL");
            }
        });

        test("does NOT throw when called INSIDE the config-loading phase", () => {
            installTestValidatedEnv({ APP_PORT: 3000 });

            withConfigLoadingPhase(() => {
                expect(() => env("APP_PORT")).not.toThrow();
            });
        });
    });

    describe("reading from the validated env snapshot", () => {
        beforeEach(() => {
            installTestValidatedEnv({
                APP_NAME: "Voltis",
                APP_PORT: 3000,
                APP_DEBUG: false,
            });
        });

        test("returns the value from the validated snapshot when the variable is present", () => {
            withConfigLoadingPhase(() => {
                expect(env<string>("APP_NAME")).toBe("Voltis");
                expect(env<number>("APP_PORT")).toBe(3000);
                expect(env<boolean>("APP_DEBUG")).toBe(false);
            });
        });

        test("returns the resolved value INSTEAD of the call-site default when the key is in the snapshot (precedence check)", () => {
            // Schema default ends up in the validated snapshot; the call-site default is
            // a safety net for unknown keys. This test pins that precedence rule against
            // regression.
            withConfigLoadingPhase(() => {
                expect(env<number>("APP_PORT", 80)).toBe(3000);
            });
        });

        test("returns the call-site default when the variable is NOT in the snapshot (unknown key path)", () => {
            withConfigLoadingPhase(() => {
                expect(env<string>("UNKNOWN_KEY", "fallback")).toBe("fallback");
            });
        });

        test("returns undefined when the variable is not in the snapshot and no default was given", () => {
            withConfigLoadingPhase(() => {
                expect(env("UNKNOWN_KEY")).toBeUndefined();
            });
        });

        test("falls back to the default when the variable IS in the snapshot but its resolved value is undefined (edge case)", () => {
            // A schema field marked optional-with-no-default may land as 'undefined' in
            // the snapshot. The helper treats this the same as 'not in the snapshot'
            // so callers get their explicit fallback, not a typed undefined surprise.
            installTestValidatedEnv({
                PRESENT_BUT_UNDEFINED: undefined,
            });

            withConfigLoadingPhase(() => {
                expect(env<string>("PRESENT_BUT_UNDEFINED", "fallback")).toBe("fallback");
            });
        });

        test("does NOT treat inherited prototype properties as snapshot entries (hasOwnProperty guard)", () => {
            // The snapshot is a plain frozen object; prototype chain lookups like
            // env('toString') must not resolve to the inherited Object.prototype.toString.
            withConfigLoadingPhase(() => {
                expect(env("toString", "fallback")).toBe("fallback");
                expect(env("constructor", "fallback")).toBe("fallback");
            });
        });
    });
});
