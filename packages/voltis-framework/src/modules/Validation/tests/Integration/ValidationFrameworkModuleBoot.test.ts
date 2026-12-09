import { afterEach, describe, expect, test } from "bun:test";

import { installTestConfigRepository } from "@voltis/modules/Testing/Internal/Config/ConfigTestHelpers";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { resetFrameworkGlobals } from "@voltis/modules/Testing/Internal/System/FrameworkGlobalsReset";
import { ValidationConfigInvalidError } from "@voltis/modules/Validation/Config/ValidationConfigInvalidError";
import { ValidationConfigMissingError } from "@voltis/modules/Validation/Config/ValidationConfigMissingError";
import { ValidationException } from "@voltis/modules/Validation/Exceptions/ValidationException";
import {
    DEFAULT_MAX_STRING_LENGTH,
    getGlobalMaxArrayItems,
    getGlobalMaxStringLength,
} from "@voltis/modules/Validation/Internal/GlobalValidationConfigAccessor";
import { ValidationFrameworkModule } from "@voltis/modules/Validation/ValidationFrameworkModule";

/**
 * `ValidationFrameworkModule.register()` reading `config/validation.ts`
 * against a real config repository. `maxStringLength` is optional, so
 * an app written before it existed boots with the default; a value that
 * is present is judged at boot, so a mistake fails the boot naming the
 * key rather than becoming a limit that refuses every request, or
 * none. This file pins the default, a configured value reaching the
 * fields, every kind of bad value, and that the required `maxArrayItems`
 * key is still checked first.
 */
function registerWithValidationTree(validationTree: Record<string, unknown>): void
{
    const repository = installTestConfigRepository();
    repository.set("validation", validationTree);
    new ValidationFrameworkModule().register(createTestServiceContainer());
}

function captureRegisterError(validationTree: Record<string, unknown>): unknown
{
    try
    {
        registerWithValidationTree(validationTree);
    }
    catch (registerError)
    {
        return registerError;
    }

    throw new Error("expected register() to throw");
}

describe("ValidationFrameworkModule.register() — validation.maxStringLength", () => {
    afterEach(function resetGlobals()
    {
        resetFrameworkGlobals();
    });

    test("left out, the fields are held to the default of 65,536 characters", () => {
        registerWithValidationTree({ maxArrayItems: 1_000 });

        expect(getGlobalMaxStringLength()).toBe(DEFAULT_MAX_STRING_LENGTH);
        expect(getGlobalMaxStringLength()).toBe(65_536);
    });

    test("a configured value is the ceiling the fields read, beside maxArrayItems", () => {
        registerWithValidationTree({ maxArrayItems: 250, maxStringLength: 12 });

        expect(getGlobalMaxStringLength()).toBe(12);
        expect(getGlobalMaxArrayItems()).toBe(250);
    });

    test.each([
        ["1, the smallest", 1],
        ["the largest safe integer", Number.MAX_SAFE_INTEGER],
    ])("%s is accepted", (_label, configuredLength) => {
        registerWithValidationTree({ maxArrayItems: 1_000, maxStringLength: configuredLength });

        expect(getGlobalMaxStringLength()).toBe(configuredLength);
    });

    test.each([
        ["zero", 0],
        ["minus one", -1],
        ["negative zero", -0],
        ["a fraction", 1.5],
        ["NaN", Number.NaN],
        ["Infinity", Number.POSITIVE_INFINITY],
        ["2 ** 53, past the safe integers", 2 ** 53],
        ["a string of digits", "65536"],
        ["null", null],
        ["true", true],
        ["an object", { characters: 10 }],
    ])("%s fails the boot with ValidationConfigInvalidError naming the key and the value", (_label, badValue) => {
        const registerError = captureRegisterError({ maxArrayItems: 1_000, maxStringLength: badValue });

        expect(registerError).toBeInstanceOf(ValidationConfigInvalidError);
        if (registerError instanceof ValidationConfigInvalidError)
        {
            expect(registerError.code).toBe("validation-config-invalid");
            expect(registerError.configKeyPath).toBe("validation.maxStringLength");
            expect(registerError.message).toContain("'validation.maxStringLength' is invalid");
            expect(registerError.message).toContain(`it is ${String(badValue)}.`);
            expect(registerError.message).toContain("config/validation.ts");
        }
    });

    test("the error is a setup mistake, not a failed validation: an Error, never a ValidationException, carrying its name as a string literal", () => {
        const registerError = captureRegisterError({ maxArrayItems: 1_000, maxStringLength: 0 });

        expect(registerError).toBeInstanceOf(Error);
        expect(registerError).not.toBeInstanceOf(ValidationException);
        expect(ValidationConfigInvalidError.displayName).toBe("ValidationConfigInvalidError");
        expect((registerError as Error).name).toBe("ValidationConfigInvalidError");
    });

    test("a missing maxArrayItems is still reported first, as ValidationConfigMissingError, whatever maxStringLength holds", () => {
        const registerError = captureRegisterError({ maxStringLength: 0 });

        expect(registerError).toBeInstanceOf(ValidationConfigMissingError);
    });
});
