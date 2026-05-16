import { afterEach, describe, expect, test } from "bun:test";

import {
    DateTimeConfigMissingError,
    DateTimeError,
    IsoPrecision,
    Weekday,
} from "voltis/datetime";
import { DateTimeFrameworkModule } from "@voltis/modules/DateTime/DateTimeFrameworkModule";
import {
    clearGlobalConfigState,
    installTestConfigRepository,
} from "@voltis/modules/Testing/Internal/Config/ConfigTestHelpers";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";

describe("DateTimeFrameworkModule.boot() — eager config validation at boot time", () =>
{
    // Regression: the DateTime module's runtime accessors
    // (`resolveIsoPrecision`, `resolveWeekStart`) call
    // `config.getOrFail` lazily, so a missing `config/datetime.ts`
    // file would not surface until the first `.toIso()` call (or
    // `LocalDate.startOfWeek()`). For a framework primitive that
    // is reached from every layer of an app, "first use" is
    // somewhere arbitrarily deep — typically a log line, an API
    // response, or worse, an asynchronous background task — and
    // by that point the boot error is decoupled from the missing
    // file in the developer's mental model.
    //
    // The fix moves the validation to `DateTimeFrameworkModule.boot()`,
    // which the kernel calls after userland config has been merged
    // into the global tree. A missing key now produces a fatal
    // `DateTimeConfigMissingError` *at boot* with a message that
    // names both the missing key and the file the developer should
    // restore.
    //
    // The contract is intentionally strict: the framework registers
    // NO fallback defaults for `datetime.iso.precision` or
    // `datetime.weekStart`. Silently substituting "reasonable"
    // defaults would mask the missing file — the rest of the app
    // would keep working with values the developer never chose.
    // Failing loud at boot keeps the contract honest.

    afterEach(() =>
    {
        clearGlobalConfigState();
    });

    describe("error paths — boot must fail when required keys are absent", () =>
    {
        test("throws DateTimeConfigMissingError when `datetime.iso.precision` is missing", () =>
        {
            // Install a config repository with `weekStart` set but
            // `iso.precision` deliberately absent. The boot pass
            // iterates required keys in order; this case proves
            // the precision key is checked.
            const repository = installTestConfigRepository();
            repository.set("datetime.weekStart", Weekday.Monday);

            const module = new DateTimeFrameworkModule();
            const container = createTestServiceContainer();
            module.register(container);

            expect(() => module.boot(container)).toThrow(DateTimeConfigMissingError);
        });

        test("throws DateTimeConfigMissingError when `datetime.weekStart` is missing", () =>
        {
            // Mirror of the above: precision present, weekStart
            // absent. Both keys are independently required.
            const repository = installTestConfigRepository();
            repository.set("datetime.iso.precision", IsoPrecision.Milliseconds);

            const module = new DateTimeFrameworkModule();
            const container = createTestServiceContainer();
            module.register(container);

            expect(() => module.boot(container)).toThrow(DateTimeConfigMissingError);
        });

        test("throws when neither datetime.* key is set (empty repository)", () =>
        {
            // The complete-absence case: no `config/datetime.ts`
            // file in the app at all.
            installTestConfigRepository();

            const module = new DateTimeFrameworkModule();
            const container = createTestServiceContainer();
            module.register(container);

            expect(() => module.boot(container)).toThrow(DateTimeConfigMissingError);
        });

        test("the error message names the offending key so the developer knows what to fix", () =>
        {
            const repository = installTestConfigRepository();
            repository.set("datetime.weekStart", Weekday.Monday);
            // iso.precision deliberately missing

            const module = new DateTimeFrameworkModule();
            const container = createTestServiceContainer();
            module.register(container);

            try
            {
                module.boot(container);
                throw new Error("Expected DateTimeConfigMissingError to be thrown");
            }
            catch (error)
            {
                expect(error).toBeInstanceOf(DateTimeConfigMissingError);
                const configMissing = error as DateTimeConfigMissingError;
                expect(configMissing.missingKey).toBe("datetime.iso.precision");
                expect(configMissing.message).toContain("datetime.iso.precision");
            }
        });

        test("the error message points the developer at the missing config file", () =>
        {
            // An error that names the file to restore is dramatically
            // more useful than a generic "config key missing" — the
            // developer should be able to act on the message without
            // consulting docs.
            installTestConfigRepository();

            const module = new DateTimeFrameworkModule();
            const container = createTestServiceContainer();
            module.register(container);

            expect(() => module.boot(container)).toThrow(/config\/datetime\.ts/u);
        });

        test("the error carries a stable machine-readable `code`", () =>
        {
            // Userland exception handlers branching on `error.code`
            // need a stable identifier. The literal type
            // `'datetime-config-missing'` is part of the public
            // API contract.
            installTestConfigRepository();

            const module = new DateTimeFrameworkModule();
            const container = createTestServiceContainer();
            module.register(container);

            try
            {
                module.boot(container);
                throw new Error("Expected DateTimeConfigMissingError to be thrown");
            }
            catch (error)
            {
                expect(error).toBeInstanceOf(DateTimeConfigMissingError);
                expect((error as DateTimeConfigMissingError).code).toBe("datetime-config-missing");
            }
        });

        test("DateTimeConfigMissingError is catchable as the module-level DateTimeError base", () =>
        {
            // The framework's exception dispatch matches on the
            // *closest* registered base — userland that registers
            // a single handler for `DateTimeError` must catch this
            // subclass automatically via prototype-chain walking.
            installTestConfigRepository();

            const module = new DateTimeFrameworkModule();
            const container = createTestServiceContainer();
            module.register(container);

            try
            {
                module.boot(container);
                throw new Error("Expected DateTimeError to be thrown");
            }
            catch (error)
            {
                expect(error).toBeInstanceOf(DateTimeError);
            }
        });
    });

    describe("happy path — boot succeeds when all required keys are set", () =>
    {
        test("does not throw when both `datetime.iso.precision` and `datetime.weekStart` are present", () =>
        {
            // Mirrors the canonical `config/datetime.ts` template
            // that newly-scaffolded Voltis apps ship with.
            const repository = installTestConfigRepository();
            repository.set("datetime.iso.precision", IsoPrecision.Milliseconds);
            repository.set("datetime.weekStart", Weekday.Monday);

            const module = new DateTimeFrameworkModule();
            const container = createTestServiceContainer();
            module.register(container);

            expect(() => module.boot(container)).not.toThrow();
        });

        test("accepts any valid IsoPrecision value (seconds, not just milliseconds)", () =>
        {
            // The validator must not narrow the accepted values
            // beyond what the underlying type permits. Pin both
            // legitimate IsoPrecision values explicitly.
            const repository = installTestConfigRepository();
            repository.set("datetime.iso.precision", IsoPrecision.Seconds);
            repository.set("datetime.weekStart", Weekday.Monday);

            const module = new DateTimeFrameworkModule();
            const container = createTestServiceContainer();
            module.register(container);

            expect(() => module.boot(container)).not.toThrow();
        });

        test("accepts any Weekday value (sunday, not just monday)", () =>
        {
            // Same logic: a US-style sunday-start app should boot
            // without the validator complaining about a non-default
            // weekStart.
            const repository = installTestConfigRepository();
            repository.set("datetime.iso.precision", IsoPrecision.Milliseconds);
            repository.set("datetime.weekStart", Weekday.Sunday);

            const module = new DateTimeFrameworkModule();
            const container = createTestServiceContainer();
            module.register(container);

            expect(() => module.boot(container)).not.toThrow();
        });
    });
});
