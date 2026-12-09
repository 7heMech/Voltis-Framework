import { describe, expect, test } from "bun:test";

import { ValidationException } from "@voltis/modules/Validation/Exceptions/ValidationException";
import { FileFieldNotSupportedError } from "@voltis/modules/Validation/Fields/Errors/FileFieldNotSupportedError";
import { FileField } from "@voltis/modules/Validation/Fields/FileField";
import { v } from "@voltis/modules/Validation/Helpers/v";

/**
 * `v.file()` while file-upload validation is not supported. The field
 * stays on `v`, but building it throws `FileFieldNotSupportedError`, so
 * an application can never ship a schema that takes any object as an
 * uploaded file. This file pins that every way of building the field
 * throws that error, before any value is validated, and that the error
 * reads as a mistake in the application's code rather than as a failed
 * validation.
 */
describe("FileField — not supported yet", () => {
    test("v.file() is still on the v namespace, and calling it throws FileFieldNotSupportedError", () => {
        expect(typeof v.file).toBe("function");

        expect(() => {
            return v.file();
        }).toThrow(FileFieldNotSupportedError);
    });

    test("building the exported FileField class directly throws the same error, so nothing gets around v.file()", () => {
        expect(() => {
            return new FileField();
        }).toThrow(FileFieldNotSupportedError);
    });

    test("a schema declaring a file field throws while it is declared, before any value is validated", () => {
        // Regression: the field checked only that the value was an
        // object, so a schema such as this one accepted any object as
        // an uploaded file, of any size and type.
        expect(() => {
            return v.schema({ avatar: v.file().required() });
        }).toThrow(FileFieldNotSupportedError);
    });

    test("the error is not a ValidationException, so the HTTP layer answers it as a server error and not as a 422", () => {
        const error = new FileFieldNotSupportedError();

        expect(error).toBeInstanceOf(Error);
        expect(error).not.toBeInstanceOf(ValidationException);
    });

    test("the message says file-upload validation is not supported yet and how to read a file until it is", () => {
        expect(() => {
            return v.file();
        }).toThrow("v.file() is not supported yet");

        const message = new FileFieldNotSupportedError().message;

        expect(message).toContain("leave the file out of the schema");
        expect(message).toContain("request.body.get()");
    });

    test("the error carries its name as a string literal, so it reads the same in a minified build", () => {
        expect(FileFieldNotSupportedError.displayName).toBe("FileFieldNotSupportedError");
        expect(new FileFieldNotSupportedError().name).toBe("FileFieldNotSupportedError");
    });
});
