import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { config } from "#voltis/modules/Config/Helpers/config";
import { ConfigKeyMissingError } from "#voltis/modules/Config/ConfigKeyMissingError";
import { ConfigNotBootstrappedError } from "#voltis/modules/Config/ConfigNotBootstrappedError";
import { ConfigRepository } from "#voltis/modules/Config/ConfigRepository";
import { ConfigSetError } from "#voltis/modules/Config/ConfigSetError";
import {
    clearGlobalConfigState,
    installTestConfigRepository,
} from "#voltis/modules/Testing/Internal/Config/ConfigTestHelpers";

/**
 * Runs a read that must throw `ConfigNotBootstrappedError` and hands
 * the error back typed, so the case can pin WHICH helper the error
 * names — the accessor raises the same class for `config()` and
 * `env()`, and "it threw" would pass for the wrong one.
 */
function captureConfigNotBootstrappedError(read: () => unknown): ConfigNotBootstrappedError
{
    try
    {
        read();
    }
    catch (thrown)
    {
        expect(thrown).toBeInstanceOf(ConfigNotBootstrappedError);

        return thrown as ConfigNotBootstrappedError;
    }

    throw new Error("expected the read to throw ConfigNotBootstrappedError, but it returned");
}

describe("config() helper", () => {
    let repository: ConfigRepository;

    beforeEach(() => {
        repository = installTestConfigRepository();
        repository.register("app", { port: 3000, name: "Voltis" });
        repository.register("database", {
            connections: { default: "postgres" },
        });
    });

    afterEach(() => {
        clearGlobalConfigState();
    });

    describe("callable invocation", () => {
        test("reads a value from the bound repository when called directly with a dot-notation key", () => {
            expect(config<number>("app.port")).toBe(3000);
            expect(config<string>("database.connections.default")).toBe("postgres");
        });

        test("returns undefined when the key does not resolve and no default was supplied", () => {
            expect(config("missing.key")).toBeUndefined();
        });

        test("returns the supplied default when the key does not resolve", () => {
            expect(config("missing.key", "fallback")).toBe("fallback");
        });

        test("ignores the supplied default when the key DOES resolve (existing value wins)", () => {
            expect(config("app.port", 9999)).toBe(3000);
        });
    });

    describe(".get() method", () => {
        test("behaves identically to the callable form when called with a key only", () => {
            expect(config.get<number>("app.port")).toBe(3000);
        });

        test("applies the default exactly like the callable form when the key is missing", () => {
            expect(config.get("missing.key", "fallback")).toBe("fallback");
        });
    });

    describe(".getOrFail() method", () => {
        test("returns the value when the key resolves (happy path)", () => {
            expect(config.getOrFail<number>("app.port")).toBe(3000);
        });

        test("throws ConfigKeyMissingError when the key does not resolve", () => {
            expect(() => config.getOrFail("missing.key")).toThrow(ConfigKeyMissingError);
        });
    });

    describe(".has() method", () => {
        test("returns true for a resolved key", () => {
            expect(config.has("app.port")).toBe(true);
        });

        test("returns false for a missing key", () => {
            expect(config.has("missing.key")).toBe(false);
        });
    });

    describe(".set() method", () => {
        test("writes to the bound repository, visible to subsequent reads", () => {
            config.set("app.timezone", "America/Chicago");

            expect(config<string>("app.timezone")).toBe("America/Chicago");
        });

        test("is in-memory only — does not touch disk (repeated calls in one process overwrite cleanly)", () => {
            config.set("app.timezone", "UTC");
            config.set("app.timezone", "Europe/London");

            expect(config<string>("app.timezone")).toBe("Europe/London");
        });

        test("throws by default when a deeper write would clobber a primitive leaf", () => {
            expect(() => config.set("app.port.secure", true)).toThrow(ConfigSetError);
            expect(config<number>("app.port")).toBe(3000);
        });

        test("passes named overwrite options through to ConfigRepository.set()", () => {
            config.set("app.port.secure", true, { overwrite: true });

            expect(config<boolean>("app.port.secure")).toBe(true);
            expect(config<Record<string, unknown>>("app.port")).toEqual({ secure: true });
        });
    });

    describe("error handling when no repository is bound", () => {
        test("throws a descriptive error when no ConfigRepository has been installed", () => {
            clearGlobalConfigState();

            expect(() => config("app.port")).toThrow(/bootstrapping/);
            expect(() => config("app.port")).toThrow(ConfigNotBootstrappedError);

            // The class is shared with the env() read, so the helper
            // name is what proves the config() site raised it.
            const error = captureConfigNotBootstrappedError(() => config("app.port"));

            expect(error.helperName).toBe("config");
        });
    });

    describe(".isBound() method — non-throwing probe for the pre-boot case", () => {
        test("returns true when a ConfigRepository has been installed", () => {
            // The beforeEach hook already installed one; this is the
            // canonical happy-path state during normal runtime.
            expect(config.isBound()).toBe(true);
        });

        test("returns false when no ConfigRepository has been installed yet (pre-boot probe)", () => {
            // The whole reason this method exists: callers can probe
            // for the pre-boot state without paying for a try/catch
            // on the throwing accessor. Used by framework primitives
            // that emit a loud-by-default behaviour when called before
            // boot (e.g. Hasher's legacy-algorithm warning).
            clearGlobalConfigState();

            expect(config.isBound()).toBe(false);
        });

        test("is non-throwing — never raises the pre-boot error that config() and config.get() would", () => {
            // Probe semantics: the whole point is to be safe to call
            // before boot. Asserting "does not throw" makes that
            // contract explicit rather than implicit.
            clearGlobalConfigState();

            expect(() => config.isBound()).not.toThrow();
        });

        test("flips back to true after a repository is bound, then back to false after clearGlobalConfigState", () => {
            // Round-trip: confirms isBound() reflects the live state
            // of the global slot rather than caching anything stale.
            clearGlobalConfigState();
            expect(config.isBound()).toBe(false);

            installTestConfigRepository();
            expect(config.isBound()).toBe(true);

            clearGlobalConfigState();
            expect(config.isBound()).toBe(false);
        });
    });
});
