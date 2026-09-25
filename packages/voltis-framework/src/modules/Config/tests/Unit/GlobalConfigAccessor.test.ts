import { afterEach, describe, expect, test } from "bun:test";
import { ConfigNotBootstrappedError } from "@voltis/modules/Config/ConfigNotBootstrappedError";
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
    tryGetGlobalConfigRepository,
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
        test("throws ConfigNotBootstrappedError, naming the config() helper, when getGlobalConfigRepository is called before any repository is installed", () => {
            resetGlobalConfigState();

            expect(() => getGlobalConfigRepository()).toThrow(ConfigNotBootstrappedError);
            expect(() => getGlobalConfigRepository()).toThrow(/^config\(\) was called before the Config module finished bootstrapping/);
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

    describe("tryGetGlobalConfigRepository — non-throwing probe", () => {
        test("returns null when no repository has been installed yet (the legitimate pre-boot state)", () => {
            // The point of this accessor is to give callers a path
            // that does NOT throw before boot. Returning null is the
            // unambiguous "not yet bound" signal — config helpers
            // wrap this as the public `config.isBound()` predicate.
            resetGlobalConfigState();

            expect(tryGetGlobalConfigRepository()).toBeNull();
        });

        test("returns the previously installed repository — same identity as getGlobalConfigRepository", () => {
            // The non-throwing variant and the throwing one must agree
            // when a repository IS bound; otherwise callers that
            // round-trip between the two would see contradictory
            // states.
            const repository = new ConfigRepository();
            setGlobalConfigRepository(repository);

            expect(tryGetGlobalConfigRepository()).toBe(repository);
            expect(tryGetGlobalConfigRepository()).toBe(getGlobalConfigRepository());
        });

        test("returns null again after resetGlobalConfigState — reflects the live slot state, no caching", () => {
            // Round-trip: confirms the probe is a live read of the
            // global slot, not a cached value. Important because the
            // probe will be called repeatedly from hot paths and must
            // never lie about the current boot state.
            setGlobalConfigRepository(new ConfigRepository());
            expect(tryGetGlobalConfigRepository()).not.toBeNull();

            resetGlobalConfigState();
            expect(tryGetGlobalConfigRepository()).toBeNull();
        });
    });

    describe("global validated-env binding", () => {
        test("throws ConfigNotBootstrappedError, naming the env() helper, when getGlobalValidatedEnv is called before any env is installed", () => {
            resetGlobalConfigState();

            expect(() => getGlobalValidatedEnv()).toThrow(ConfigNotBootstrappedError);
            expect(() => getGlobalValidatedEnv()).toThrow(/^env\(\) was called before environment schema validation completed/);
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
