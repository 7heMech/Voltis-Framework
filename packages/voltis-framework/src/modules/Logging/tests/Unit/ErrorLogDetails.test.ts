import { describe, expect, test } from "bun:test";

import { ErrorLogDetails } from "#voltis/modules/Logging/ErrorLogDetails";

/**
 * Which of an error's own properties a log writes. Every own property is
 * written unless the error declares otherwise, since a log that drops an
 * error's `code` hides what failed; `leaveOut()` and `limitTo()` are how
 * an error keeps a secret, personal data or a row's values out of the
 * log. This file pins both declarations, that the latest one replaces an
 * earlier one, and that the declaration hides itself from the error's
 * own properties.
 */

function errorWithFields(): Error
{
    return Object.assign(new Error("Refused."), { code: "E_REFUSED", email: "someone@example.com", detail: "row values" });
}

describe("ErrorLogDetails", () => {
    test("logs every own property of an error that declares nothing", () => {
        const error = errorWithFields();

        expect(ErrorLogDetails.isLogged(error, "code")).toBe(true);
        expect(ErrorLogDetails.isLogged(error, "email")).toBe(true);
        expect(ErrorLogDetails.isLogged(error, Symbol.for("tenant"))).toBe(true);
    });

    test("leaveOut() keeps the named properties out of the log and every other one in", () => {
        const error = ErrorLogDetails.leaveOut(errorWithFields(), ["email"]);

        expect(ErrorLogDetails.isLogged(error, "email")).toBe(false);
        expect(ErrorLogDetails.isLogged(error, "code")).toBe(true);
        expect(ErrorLogDetails.isLogged(error, "detail")).toBe(true);
    });

    test("limitTo() logs only the named properties, so a field added to a library's error later stays out", () => {
        const error = ErrorLogDetails.limitTo(errorWithFields(), ["code"]);

        expect(ErrorLogDetails.isLogged(error, "code")).toBe(true);
        expect(ErrorLogDetails.isLogged(error, "detail")).toBe(false);
        expect(ErrorLogDetails.isLogged(error, "addedLater")).toBe(false);
        expect(ErrorLogDetails.isLogged(error, Symbol.for("code"))).toBe(false);
    });

    test("limitTo() with an empty list logs none of the error's own properties", () => {
        const error = ErrorLogDetails.limitTo(errorWithFields(), []);

        expect(ErrorLogDetails.isLogged(error, "code")).toBe(false);
    });

    test("the latest declaration replaces an earlier one", () => {
        const error = ErrorLogDetails.limitTo(errorWithFields(), ["code"]);

        ErrorLogDetails.leaveOut(error, ["email"]);

        expect(ErrorLogDetails.isLogged(error, "detail")).toBe(true);
        expect(ErrorLogDetails.isLogged(error, "email")).toBe(false);
    });

    test("returns the error it was given, so a class can declare from its constructor or a caller as it throws", () => {
        const error = errorWithFields();

        expect(ErrorLogDetails.leaveOut(error, ["email"])).toBe(error);
        expect(ErrorLogDetails.limitTo(error, ["code"])).toBe(error);
    });

    test("hides the declaration from the error's own enumerable properties, so it is never logged itself", () => {
        const error = ErrorLogDetails.leaveOut(errorWithFields(), ["email"]);

        expect(Object.keys(error)).toEqual(["code", "email", "detail"]);
        expect(Object.getOwnPropertySymbols(error).every((key) => Object.prototype.propertyIsEnumerable.call(error, key) === false)).toBe(true);
    });

    test("keeps the list it was given unchanged when the caller's array changes later", () => {
        const names = ["email"];
        const error = ErrorLogDetails.leaveOut(errorWithFields(), names);

        names.push("code");

        expect(ErrorLogDetails.isLogged(error, "code")).toBe(true);
    });
});
