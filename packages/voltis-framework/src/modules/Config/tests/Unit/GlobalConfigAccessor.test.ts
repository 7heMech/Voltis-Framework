import { afterEach, describe, expect, test } from "bun:test";
import { ConfigRepository } from "@voltis/modules/Config/ConfigRepository";
import {
    endConfigFileLoadingPhase,
    getGlobalConfigRepository,
    getGlobalValidatedEnv,
    isCurrentlyLoadingConfigFiles,
    resetGlobalConfigState,
    setGlobalConfigRepository,
    setGlobalValidatedEnv,
    startConfigFileLoadingPhase,
} from "@voltis/modules/Config/GlobalConfigAccessor";

describe("GlobalConfigAccessor", () => {
    afterEach(() => {
        // Voltis's Config helpers are backed by `globalThis` state (so bundled +
        // dynamically imported config share one accessor). Leaving it dirty across
        // tests would silently couple test files, so every test that touches the
        // accessor MUST reset it after.
        resetGlobalConfigState();
    });

    describe("global ConfigRepository binding", () => {
        test("throws a descriptive error when getGlobalConfigRepository is called before any repository is installed", () => {
            resetGlobalConfigState();

            expect(() => getGlobalConfigRepository()).toThrow(/bootstrapping/);
        });

        test("returns the previously installed ConfigRepository once setGlobalConfigRepository has been called", () => {
            const repository = new ConfigRepository();
            setGlobalConfigRepository(repository);

            expect(getGlobalConfigRepository()).toBe(repository);
        });

        test("allows rebinding to a fresh repository, replacing the previous one (supports test isolation patterns)", () => {
            const firstRepository = new ConfigRepository();
            const secondRepository = new ConfigRepository();
            setGlobalConfigRepository(firstRepository);

            setGlobalConfigRepository(secondRepository);

            expect(getGlobalConfigRepository()).toBe(secondRepository);
        });
    });

    describe("global validated-env binding", () => {
        test("throws a descriptive error when getGlobalValidatedEnv is called before any env is installed", () => {
            resetGlobalConfigState();

            expect(() => getGlobalValidatedEnv()).toThrow(/validation completed/);
        });

        test("returns the previously installed validated-env record once setGlobalValidatedEnv has been called", () => {
            const validatedEnv = Object.freeze({ APP_PORT: 3000 });
            setGlobalValidatedEnv(validatedEnv);

            expect(getGlobalValidatedEnv()).toBe(validatedEnv);
        });
    });

    describe("config-file-loading phase flag", () => {
        test("defaults to off so env() is forbidden outside of the config-loading window", () => {
            resetGlobalConfigState();

            expect(isCurrentlyLoadingConfigFiles()).toBe(false);
        });

        test("switches on when startConfigFileLoadingPhase() is called and off when endConfigFileLoadingPhase() is called", () => {
            startConfigFileLoadingPhase();
            expect(isCurrentlyLoadingConfigFiles()).toBe(true);

            endConfigFileLoadingPhase();
            expect(isCurrentlyLoadingConfigFiles()).toBe(false);
        });
    });

    describe("resetGlobalConfigState", () => {
        test("clears the bound repository so the next get throws the pre-boot error again", () => {
            setGlobalConfigRepository(new ConfigRepository());

            resetGlobalConfigState();

            expect(() => getGlobalConfigRepository()).toThrow();
        });

        test("clears the validated env so the next get throws the pre-validation error again", () => {
            setGlobalValidatedEnv({ APP_PORT: 3000 });

            resetGlobalConfigState();

            expect(() => getGlobalValidatedEnv()).toThrow();
        });

        test("turns the config-file-loading phase flag off even when it was on at reset time", () => {
            startConfigFileLoadingPhase();

            resetGlobalConfigState();

            expect(isCurrentlyLoadingConfigFiles()).toBe(false);
        });
    });
});
