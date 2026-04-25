import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { config } from "@voltis/modules/Config/Helpers/config";
import { ConfigKeyMissingError } from "@voltis/modules/Config/ConfigKeyMissingError";
import { ConfigRepository } from "@voltis/modules/Config/ConfigRepository";
import { ConfigSetError } from "@voltis/modules/Config/ConfigSetError";
import {
    clearGlobalConfigState,
    installTestConfigRepository,
} from "@voltis/modules/Testing/Internal/Config/ConfigTestHelpers";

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
        });
    });
});
