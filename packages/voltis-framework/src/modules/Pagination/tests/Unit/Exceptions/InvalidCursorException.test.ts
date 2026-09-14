import { describe, expect, test } from "bun:test";

import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
import { InvalidCursorException } from "@voltis/modules/Pagination/Exceptions/InvalidCursorException";

/**
 * The HTTP translation of a refused cursor: what a client is told (a
 * 400, a stable code, a message that says what to do), and what it is
 * never told (which check refused the token).
 */

describe("InvalidCursorException", () => {
    test("is an HttpException rendered as 400 Bad Request with the code invalid_cursor", () => {
        const exception = new InvalidCursorException();

        expect(exception).toBeInstanceOf(HttpException);
        expect(exception.statusCode).toBe(HttpStatus.BAD_REQUEST);
        expect(exception.code).toBe("invalid_cursor");
    });

    test("carries the minification-safe displayName and name", () => {
        expect(InvalidCursorException.displayName).toBe("InvalidCursorException");
        expect(new InvalidCursorException().name).toBe("InvalidCursorException");
    });

    test("the default message tells the client what to do and nothing about why", () => {
        const exception = new InvalidCursorException();

        expect(exception.message).toBe("The pagination cursor is invalid. Request the first page again.");
        expect(exception.message).not.toMatch(/decrypt|signature|fingerprint|json/iu);
    });

    test("a custom message replaces the default", () => {
        expect(new InvalidCursorException("The cursor in 'before' was issued as a next cursor: send it as 'after'.").message)
            .toBe("The cursor in 'before' was issued as a next cursor: send it as 'after'.");
    });

    test("preserves a cause — the refusing error stays with the server, for its own logs", () => {
        const cause = new Error("the codec's refusal");

        expect(new InvalidCursorException(undefined, { cause }).cause).toBe(cause);
    });

    test("carries no cause when none was given", () => {
        expect(new InvalidCursorException().cause).toBeUndefined();
    });
});
