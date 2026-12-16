import { afterEach, describe, expect, test } from "bun:test";

import { ConsoleConfigMissingError } from "#voltis/modules/Console/Config/ConsoleConfigMissingError";
import { ConsoleFrameworkModule } from "#voltis/modules/Console/ConsoleFrameworkModule";
import { ConsoleError } from "#voltis/modules/Console/Errors/ConsoleError";
import { AnsiMode } from "#voltis/modules/Console/Io/AnsiMode";
import type { ConfigRepository } from "#voltis/modules/Config/ConfigRepository";
import {
    clearGlobalConfigState,
    installTestConfigRepository,
} from "#voltis/modules/Testing/Internal/Config/ConfigTestHelpers";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";

/**
 * The console channel's boot contract: `register()` eagerly validates
 * the three required `console.*` keys so a missing or incomplete
 * `config/console.ts` fails the boot loudly instead of surfacing later
 * as an opaque `undefined` inside the kernel's environment policy.
 * `boot()` deliberately does nothing — no manifest work, no container
 * registrations, so an HTTP boot never pays any console cost.
 */
function installRepositoryWith(keys: Readonly<Record<string, unknown>>): ConfigRepository
{
    const repository = installTestConfigRepository();

    for (const [key, value] of Object.entries(keys))
    {
        repository.set(key, value);
    }

    return repository;
}

function registerModule(): void
{
    new ConsoleFrameworkModule().register(createTestServiceContainer());
}

function expectRegisterToThrowMissing(expectedMissingKey: string): void
{
    try
    {
        registerModule();
        throw new Error("Expected ConsoleConfigMissingError to be thrown");
    }
    catch (error)
    {
        expect(error).toBeInstanceOf(ConsoleConfigMissingError);
        const configMissing = error as ConsoleConfigMissingError;
        expect(configMissing.missingKey).toBe(expectedMissingKey);
        expect(configMissing.message).toContain(expectedMissingKey);
    }
}

describe("ConsoleFrameworkModule.register() — fail-loud console.* config validation", () => {
    afterEach(() => {
        clearGlobalConfigState();
    });

    describe("error paths — each required key is independently validated", () => {
        test("throws ConsoleConfigMissingError naming console.ansi when only the ansi key is absent", () => {
            // The other two keys are present (with deliberately falsy
            // values), so the only failable check is the ansi one.
            installRepositoryWith({
                "console.interactive": false,
                "console.banner": false,
            });

            expectRegisterToThrowMissing("console.ansi");
        });

        test("throws ConsoleConfigMissingError naming console.interactive when only the interactive key is absent", () => {
            installRepositoryWith({
                "console.ansi": AnsiMode.Auto,
                "console.banner": true,
            });

            expectRegisterToThrowMissing("console.interactive");
        });

        test("throws ConsoleConfigMissingError naming console.banner when only the banner key is absent", () => {
            installRepositoryWith({
                "console.ansi": AnsiMode.Auto,
                "console.interactive": true,
            });

            expectRegisterToThrowMissing("console.banner");
        });

        test("an entirely empty config tree fails on console.ansi — the first required key in declaration order", () => {
            installTestConfigRepository();

            expectRegisterToThrowMissing("console.ansi");
        });

        test("the error message points the developer at the config/console.ts file to restore", () => {
            installTestConfigRepository();

            expect(() => registerModule()).toThrow(/config\/console\.ts/u);
        });

        test("the error carries the stable machine-readable code and is catchable as the ConsoleError base", () => {
            installTestConfigRepository();

            try
            {
                registerModule();
                throw new Error("Expected ConsoleConfigMissingError to be thrown");
            }
            catch (error)
            {
                expect(error).toBeInstanceOf(ConsoleError);
                expect((error as ConsoleConfigMissingError).code).toBe("console-config-missing");
            }
        });
    });

    describe("happy path — a complete console namespace registers cleanly", () => {
        test("does not throw when all three keys are present, including falsy boolean values", () => {
            // `interactive: false` and `banner: false` pin presence
            // semantics: validation checks that a key EXISTS, never
            // that its value is truthy.
            installRepositoryWith({
                "console.ansi": AnsiMode.Never,
                "console.interactive": false,
                "console.banner": false,
            });

            expect(() => registerModule()).not.toThrow();
        });
    });
});

describe("ConsoleFrameworkModule.boot() — declared no-op", () => {
    afterEach(() => {
        clearGlobalConfigState();
    });

    test("boot() completes without throwing and without reading config at all", () => {
        // No repository is installed: if boot() touched the config
        // tree, the global accessor's pre-boot guard would throw.
        const module = new ConsoleFrameworkModule();

        expect(() => module.boot(createTestServiceContainer())).not.toThrow();
    });
});
