import { describe, expect, test } from "bun:test";
import { MalformedInputException } from "#voltis/modules/Http/Exceptions/MalformedInputException";
import { HttpException } from "#voltis/modules/Http/Exceptions/HttpException";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";

describe("MalformedInputException — default construction", () => {
    test("uses HTTP 400 Bad Request: a too-complex/too-large input shape is bad CLIENT input, not a server fault", () => {
        // Pinned against the enum's numeric value so a renamed constant cannot silently drift
        // the wire status away from the 400 the expansion-guard contract promises.
        expect(HttpStatus.BAD_REQUEST).toBe(400);
        expect(new MalformedInputException().statusCode).toBe(400);
        expect(new MalformedInputException().statusCode).toBe(HttpStatus.BAD_REQUEST);
    });

    test("carries the exact machine-readable code 'malformed_input' so userland distinguishes it from a body parse failure", () => {
        // The code — not merely the 400 — is the path-unique signal: it lets userland log a
        // too-complex input (a possible abuse signal) separately from 'malformed_body'.
        expect(new MalformedInputException().code).toBe("malformed_input");
    });

    test("uses the default message when none is provided", () => {
        expect(new MalformedInputException().message).toBe("The request input could not be expanded.");
    });

    test("sets the instance name to 'MalformedInputException'", () => {
        expect(new MalformedInputException().name).toBe("MalformedInputException");
    });

    test("carries the minification-safe static displayName 'MalformedInputException'", () => {
        // Read by readConstructorName(...) for diagnostics; a mangled bundle would otherwise
        // surface a single-letter class name.
        expect(MalformedInputException.displayName).toBe("MalformedInputException");
    });

    test("is an instanceof HttpException (and Error) so prototype-chain handler dispatch claims it", () => {
        const exception = new MalformedInputException();

        expect(exception).toBeInstanceOf(HttpException);
        expect(exception).toBeInstanceOf(Error);
    });

    test("cause is undefined when no options bag is provided", () => {
        expect(new MalformedInputException().cause).toBeUndefined();
    });
});

describe("MalformedInputException — explicit construction", () => {
    test("uses the provided custom message verbatim", () => {
        expect(new MalformedInputException("custom").message).toBe("custom");
    });

    test("preserves the cause passed through the options bag for server-side diagnostics", () => {
        const root = new Error("root cause");
        const exception = new MalformedInputException("custom", { cause: root });

        expect(exception.message).toBe("custom");
        expect(exception.cause).toBe(root);
    });

    test("keeps the default status/code even when a custom message and cause are supplied", () => {
        // The status and code are fixed by the class, not derived from the message — a custom
        // message must never change the 400 / 'malformed_input' contract.
        const exception = new MalformedInputException("anything", { cause: new Error("x") });

        expect(exception.statusCode).toBe(HttpStatus.BAD_REQUEST);
        expect(exception.code).toBe("malformed_input");
    });
});

describe("MalformedInputException — an explicit empty message", () => {
    test("an empty-string custom message is honoured as-is (not replaced by the default)", () => {
        // The default applies only when `message` is undefined; an explicit empty string is a
        // caller-supplied value and must survive the `?? default` guard.
        expect(new MalformedInputException("").message).toBe("");
    });
});
