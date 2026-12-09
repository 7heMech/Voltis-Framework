import { describe, expect, test } from "bun:test";

import { ValidationException } from "@voltis/modules/Validation/Exceptions/ValidationException";
import { PhoneFieldNotSupportedError } from "@voltis/modules/Validation/Fields/Errors/PhoneFieldNotSupportedError";
import { PhoneField } from "@voltis/modules/Validation/Fields/PhoneField";
import { v } from "@voltis/modules/Validation/Helpers/v";

/**
 * `v.phone()` while phone-number validation is not supported. The
 * field stays on `v`, but building it throws `PhoneFieldNotSupportedError`,
 * so an application can never ship a schema that takes any string as a
 * phone number. This file pins that every way of building the field
 * throws that error, before any value is validated, and that the error
 * reads as a mistake in the application's code rather than as a failed
 * validation.
 */
function catchErrorFrom(buildField: () => unknown): unknown
{
    try
    {
        buildField();
    }
    catch (thrownError)
    {
        return thrownError;
    }

    throw new Error("Building the phone field did not throw.");
}

describe("PhoneField — not supported yet", () => {
    test("v.phone() is still on the v namespace, and calling it throws PhoneFieldNotSupportedError", () => {
        expect(typeof v.phone).toBe("function");

        const thrownError = catchErrorFrom(() => {
            return v.phone();
        });

        expect(thrownError).toBeInstanceOf(PhoneFieldNotSupportedError);
    });

    test("building the exported PhoneField class directly throws the same error, so nothing gets around v.phone()", () => {
        const thrownError = catchErrorFrom(() => {
            return new PhoneField();
        });

        expect(thrownError).toBeInstanceOf(PhoneFieldNotSupportedError);
    });

    test("a schema declaring a phone field throws while it is declared, before any value is validated", () => {
        // Regression: the field's rule was never attached, so a schema
        // such as this one accepted any string as a phone number,
        // including an empty string and one of 100,000 characters.
        const thrownError = catchErrorFrom(() => {
            return v.schema({ phone: v.phone().required() });
        });

        expect(thrownError).toBeInstanceOf(PhoneFieldNotSupportedError);
    });

    test("the error is not a ValidationException, so the HTTP layer answers it as a server error and not as a 422", () => {
        const thrownError = catchErrorFrom(() => {
            return v.phone();
        });

        expect(thrownError).toBeInstanceOf(Error);
        expect(thrownError).not.toBeInstanceOf(ValidationException);
    });

    test("the message says phone-number validation is not supported yet and names the field to use instead", () => {
        const thrownError = catchErrorFrom(() => {
            return v.phone();
        });

        expect(thrownError).toBeInstanceOf(PhoneFieldNotSupportedError);
        if (thrownError instanceof PhoneFieldNotSupportedError)
        {
            expect(thrownError.message).toContain("v.phone() is not supported yet");
            expect(thrownError.message).toContain("v.string()");
            expect(thrownError.message).toContain(".max()");
        }
    });

    test("the error carries its name as a string literal, so it reads the same in a minified build", () => {
        const thrownError = catchErrorFrom(() => {
            return v.phone();
        });

        expect(PhoneFieldNotSupportedError.displayName).toBe("PhoneFieldNotSupportedError");
        expect(thrownError).toBeInstanceOf(PhoneFieldNotSupportedError);
        if (thrownError instanceof PhoneFieldNotSupportedError)
        {
            expect(thrownError.name).toBe("PhoneFieldNotSupportedError");
        }
    });
});
