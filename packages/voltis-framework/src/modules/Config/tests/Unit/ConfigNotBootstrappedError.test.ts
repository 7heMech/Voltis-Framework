import { describe, expect, test } from "bun:test";
import { ConfigNotBootstrappedError } from "@voltis/modules/Config/ConfigNotBootstrappedError";
import { EnvAccessError } from "@voltis/modules/Config/EnvAccessError";
import { ConfigNotBootstrappedError as ConfigNotBootstrappedErrorFromBarrel } from "@voltis/modules/Config/main";

const CONFIG_HELPER_MESSAGE =
    "config() was called before the Config module finished bootstrapping. " +
    "Ensure the Application has started booting before reading config at runtime.";

const ENV_HELPER_MESSAGE =
    "env() was called before environment schema validation completed. " +
    "env() is only valid inside config/*.ts files during ConfigBootstrapper's load phase.";

describe("ConfigNotBootstrappedError", () => {
    test("extends the native Error so it can be caught as an Error in generic handlers", () => {
        const error = new ConfigNotBootstrappedError("config");

        expect(error).toBeInstanceOf(Error);
        expect(error).toBeInstanceOf(ConfigNotBootstrappedError);
    });

    test("sets its name to 'ConfigNotBootstrappedError' so it is distinguishable in logs and error banners", () => {
        const error = new ConfigNotBootstrappedError("config");

        expect(error.name).toBe("ConfigNotBootstrappedError");
    });

    test("carries a static displayName that survives identifier mangling in a minified build", () => {
        expect(ConfigNotBootstrappedError.displayName).toBe("ConfigNotBootstrappedError");
    });

    test.each([
        ["config"],
        ["env"],
    ] as const)("exposes the helper name '%s' passed to the constructor as a typed public property", (helperName) => {
        const error = new ConfigNotBootstrappedError(helperName);

        expect(error.helperName).toBe(helperName);
    });

    test("names config() and states the Application must have started booting when the config helper read too early", () => {
        const error = new ConfigNotBootstrappedError("config");

        expect(error.message).toBe(CONFIG_HELPER_MESSAGE);
    });

    test("names env() and states where env() is legal (config/*.ts during the load phase) when the env helper read too early", () => {
        const error = new ConfigNotBootstrappedError("env");

        expect(error.message).toBe(ENV_HELPER_MESSAGE);
    });

    test("writes a different message per helper, each naming only the helper that was actually called", () => {
        const configError = new ConfigNotBootstrappedError("config");
        const envError = new ConfigNotBootstrappedError("env");

        expect(configError.message).not.toBe(envError.message);

        expect(configError.message).toContain("config()");
        expect(configError.message).not.toContain("env()");

        expect(envError.message).toContain("env()");
        expect(envError.message).not.toContain("config()");
    });

    test("is a separate class from EnvAccessError, so a bootless caller can tell the two reads apart by class", () => {
        // EnvAccessError is env() called OUTSIDE the config-loading
        // phase; ConfigNotBootstrappedError is a read before the Config
        // module published anything at all. Both are typed so a caller
        // with no booted application matches them by class, never by
        // message text — which only holds if neither is an instance of
        // the other.
        const notBootstrapped = new ConfigNotBootstrappedError("env");
        const outsideLoadingPhase = new EnvAccessError("APP_PORT");

        expect(notBootstrapped).not.toBeInstanceOf(EnvAccessError);
        expect(outsideLoadingPhase).not.toBeInstanceOf(ConfigNotBootstrappedError);
    });

    test("is reachable through the Config barrel as the very same class object, so userland can match it by class", () => {
        expect(ConfigNotBootstrappedErrorFromBarrel).toBe(ConfigNotBootstrappedError);
        expect(new ConfigNotBootstrappedErrorFromBarrel("config")).toBeInstanceOf(ConfigNotBootstrappedError);
    });

    test("accepts only the two helper names at the type level — the helper-name union is closed", () => {
        // Never called: the pin is the compile error on a third helper
        // name, which has no message of its own.
        const declareWithUnknownHelper = (): ConfigNotBootstrappedError =>
            // @ts-expect-error — helperName is the closed union "config" | "env"
            new ConfigNotBootstrappedError("hash");

        expect(typeof declareWithUnknownHelper).toBe("function");
    });
});
