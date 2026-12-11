import { describe, expect, test } from "bun:test";
import { MalformedInputException } from "#voltis/modules/Http/Exceptions/MalformedInputException";
import { HttpException } from "#voltis/modules/Http/Exceptions/HttpException";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import {
    MaxNestingDepthExceededError,
    MaxFieldCountExceededError,
} from "#voltis/modules/Utilities/BracketKeyExpander/Errors/KeyExpansionError";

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

describe("MalformedInputException.fromExpansionError", () => {
    test("for the 'body' surface, builds the exact interpolated message and preserves the engine error as cause", () => {
        // A real depth-limit error so the interpolated `error.message` is genuinely exercised
        // rather than stubbed: 'Input key "a[b]" nests 2 levels deep, exceeding the maximum of 1.'
        const source = new MaxNestingDepthExceededError("a[b]", 2, 1);
        const exception = MalformedInputException.fromExpansionError(source, "body");

        expect(exception.message).toBe(
            `The request body could not be expanded: ${source.message}`
        );
        expect(exception.message).toBe(
            'The request body could not be expanded: Input key "a[b]" nests 2 levels deep, exceeding the maximum of 1.'
        );
        expect(exception.cause).toBe(source);
    });

    test("for the 'query' surface, builds the exact interpolated message and preserves the engine error as cause", () => {
        const source = new MaxNestingDepthExceededError("user[address][city]", 3, 2);
        const exception = MalformedInputException.fromExpansionError(source, "query");

        expect(exception.message).toBe(
            `The request query could not be expanded: ${source.message}`
        );
        expect(exception.cause).toBe(source);
    });

    test("the built exception keeps the 400 status and 'malformed_input' code regardless of surface", () => {
        // Both surfaces map to the same wire contract — only the message names which surface failed.
        const bodyException = MalformedInputException.fromExpansionError(
            new MaxFieldCountExceededError(1000),
            "body"
        );
        const queryException = MalformedInputException.fromExpansionError(
            new MaxFieldCountExceededError(1000),
            "query"
        );

        for (const exception of [bodyException, queryException])
        {
            expect(exception.statusCode).toBe(HttpStatus.BAD_REQUEST);
            expect(exception.code).toBe("malformed_input");
            expect(exception).toBeInstanceOf(MalformedInputException);
        }
    });

    test("interpolates a field-count error message faithfully — the breadth guard's wording reaches the response-adjacent message", () => {
        const source = new MaxFieldCountExceededError(1000);
        const exception = MalformedInputException.fromExpansionError(source, "body");

        expect(exception.message).toBe(
            "The request body could not be expanded: Input has more than the maximum of 1000 fields."
        );
        expect(exception.cause).toBe(source);
    });

    test("the built exception is an instanceof MalformedInputException (and HttpException) for handler dispatch", () => {
        const exception = MalformedInputException.fromExpansionError(
            new MaxNestingDepthExceededError("a[b]", 2, 1),
            "body"
        );

        expect(exception).toBeInstanceOf(MalformedInputException);
        expect(exception).toBeInstanceOf(HttpException);
        expect(exception.name).toBe("MalformedInputException");
    });
});

describe("MalformedInputException — adversarial message interpolation", () => {
    test("does not truncate or reinterpret a source message containing unicode and bracket characters", () => {
        // A malformed-but-verbatim-stored key can itself carry brackets and astral characters;
        // the interpolation must pass them through unchanged (no re-parsing, no truncation).
        const trickyKey = "naïve[🙂][b";
        const source = new MaxNestingDepthExceededError(trickyKey, 3, 2);
        const exception = MalformedInputException.fromExpansionError(source, "query");

        expect(exception.message).toContain(trickyKey);
        expect(exception.message.startsWith("The request query could not be expanded: ")).toBe(true);
    });

    test("preserves an embedded NUL code point in the interpolated message byte-for-byte", () => {
        // Written as an escape so the file stays plain-text; the paired charCodeAt assertion pins
        // the intended U+0000 byte against silent drift.
        const keyWithNul = "a\x00b";
        expect(keyWithNul.charCodeAt(1)).toBe(0);

        const source = new MaxNestingDepthExceededError(keyWithNul, 2, 1);
        const exception = MalformedInputException.fromExpansionError(source, "body");

        expect(exception.message).toContain(keyWithNul);
        const nulIndex = exception.message.indexOf("a\x00b");
        expect(exception.message.charCodeAt(nulIndex + 1)).toBe(0);
    });

    test("an empty-string custom message is honoured as-is (not replaced by the default)", () => {
        // The default applies only when `message` is undefined; an explicit empty string is a
        // caller-supplied value and must survive the `?? default` guard.
        expect(new MalformedInputException("").message).toBe("");
    });
});
