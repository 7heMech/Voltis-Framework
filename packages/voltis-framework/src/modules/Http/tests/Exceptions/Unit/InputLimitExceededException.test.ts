import { describe, expect, test } from "bun:test";

import { HttpException } from "#voltis/modules/Http/Exceptions/HttpException";
import { InputLimitExceededException } from "#voltis/modules/Http/Exceptions/InputLimitExceededException";
import { MalformedInputException } from "#voltis/modules/Http/Exceptions/MalformedInputException";

/**
 * The exception an input limit throws. It must answer exactly as a
 * MalformedInputException does, so a client and a handler mapped to
 * that class see no difference, while carrying the setting that refused
 * the input and its value, which the default handler records and which
 * the client is not told.
 */

describe("InputLimitExceededException", () => {
    const exception = new InputLimitExceededException(
        "The request body holds more than 10 values, the 'http.jsonBody.maxValues' limit.",
        "http.jsonBody.maxValues",
        10,
        { clientMessage: "The request body holds more values than this server accepts." }
    );

    test("answers as a MalformedInputException does: 400 and the code malformed_input", () => {
        expect(exception).toBeInstanceOf(MalformedInputException);
        expect(exception).toBeInstanceOf(HttpException);
        expect(exception.statusCode).toBe(400);
        expect(exception.code).toBe("malformed_input");
    });

    test("carries the setting that refused the input and its value", () => {
        expect(exception.limitSetting).toBe("http.jsonBody.maxValues");
        expect(exception.limit).toBe(10);
    });

    test("tells the client its client message, and keeps the setting in the message for the server", () => {
        expect(exception.clientMessage).toBe("The request body holds more values than this server accepts.");
        expect(exception.message).toContain("http.jsonBody.maxValues");
    });

    test("has a name and a displayName of its own, which survive minification", () => {
        expect(exception.name).toBe("InputLimitExceededException");
        expect(InputLimitExceededException.displayName).toBe("InputLimitExceededException");
    });
});
