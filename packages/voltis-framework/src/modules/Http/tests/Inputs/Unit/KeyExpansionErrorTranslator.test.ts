import { describe, expect, test } from "bun:test";

import { RequestInputSurface } from "#voltis/modules/Http/Enums/RequestInputSurface";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import { HttpException } from "#voltis/modules/Http/Exceptions/HttpException";
import { InputLimitExceededException } from "#voltis/modules/Http/Exceptions/InputLimitExceededException";
import { MalformedInputException } from "#voltis/modules/Http/Exceptions/MalformedInputException";
import { KeyExpansionErrorTranslator } from "#voltis/modules/Http/Inputs/KeyExpansionErrorTranslator";
import {
    KeyExpansionError,
    MaxFieldCountExceededError,
    MaxNestingDepthExceededError,
} from "#voltis/modules/Utilities/BracketKeyExpander/Errors/KeyExpansionError";

/**
 * How an error from the bracket-key expander becomes the 400 a form
 * body or a query string answers. The expander knows nothing of HTTP or
 * of settings, so this is where its two limits are named: a refusal by
 * one is an InputLimitExceededException carrying the setting and its
 * value, which is what lets the default handler record it, and any
 * other expansion error stays a plain MalformedInputException, which
 * the handler must not mistake for a limit. The message names the
 * surface and carries the engine's message unchanged, and the engine's
 * error is kept as the cause.
 */

describe("KeyExpansionErrorTranslator.toHttpException", () => {
    describe("the expander's two limits", () => {
        test("a key nested too deeply is past http.bracketExpansion.maxDepth, with the limit's value", () => {
            const source = new MaxNestingDepthExceededError("a[b]", 2, 1);
            const exception = KeyExpansionErrorTranslator.toHttpException(source, RequestInputSurface.Body);

            expect(exception).toBeInstanceOf(InputLimitExceededException);
            expect((exception as InputLimitExceededException).limitSetting).toBe("http.bracketExpansion.maxDepth");
            expect((exception as InputLimitExceededException).limit).toBe(1);
        });

        test("too many fields is past http.bracketExpansion.maxFields, with the limit's value", () => {
            const exception = KeyExpansionErrorTranslator.toHttpException(new MaxFieldCountExceededError(1000), RequestInputSurface.Query);

            expect(exception).toBeInstanceOf(InputLimitExceededException);
            expect((exception as InputLimitExceededException).limitSetting).toBe("http.bracketExpansion.maxFields");
            expect((exception as InputLimitExceededException).limit).toBe(1000);
        });

        test("either is still a MalformedInputException and an HttpException, answering 400 malformed_input", () => {
            for (const source of [new MaxNestingDepthExceededError("a[b]", 2, 1), new MaxFieldCountExceededError(1000)])
            {
                const exception = KeyExpansionErrorTranslator.toHttpException(source, RequestInputSurface.Body);

                expect(exception).toBeInstanceOf(MalformedInputException);
                expect(exception).toBeInstanceOf(HttpException);
                expect(exception.statusCode).toBe(HttpStatus.BAD_REQUEST);
                expect(exception.code).toBe("malformed_input");
            }
        });
    });

    test("any other expansion error is a plain MalformedInputException, never mistaken for a limit", () => {
        const exception = KeyExpansionErrorTranslator.toHttpException(new KeyExpansionError("The input could not be read."), RequestInputSurface.Body);

        expect(exception).toBeInstanceOf(MalformedInputException);
        expect(exception).not.toBeInstanceOf(InputLimitExceededException);
    });

    describe("the message", () => {
        test("names the surface and carries the engine's message, with the engine's error as the cause", () => {
            const source = new MaxNestingDepthExceededError("a[b]", 2, 1);

            const bodyException = KeyExpansionErrorTranslator.toHttpException(source, RequestInputSurface.Body);
            const queryException = KeyExpansionErrorTranslator.toHttpException(source, RequestInputSurface.Query);

            expect(bodyException.message).toBe('The request body could not be expanded: Input key "a[b]" nests 2 levels deep, exceeding the maximum of 1.');
            expect(queryException.message).toBe(`The request query could not be expanded: ${source.message}`);
            expect(bodyException.cause).toBe(source);
        });

        test("passes a key with brackets and astral characters through unchanged", () => {
            // A malformed-but-verbatim-stored key can itself carry brackets and astral characters;
            // the message must pass them through unchanged (no re-parsing, no truncation).
            const trickyKey = "naïve[🙂][b";
            const exception = KeyExpansionErrorTranslator.toHttpException(new MaxNestingDepthExceededError(trickyKey, 3, 2), RequestInputSurface.Query);

            expect(exception.message).toContain(trickyKey);
            expect(exception.message.startsWith("The request query could not be expanded: ")).toBe(true);
        });

        test("keeps an embedded NUL code point byte for byte", () => {
            // Written as an escape so the file stays plain-text; the paired charCodeAt assertion pins
            // the intended U+0000 byte against silent drift.
            const keyWithNul = "a\x00b";

            expect(keyWithNul.charCodeAt(1)).toBe(0);

            const exception = KeyExpansionErrorTranslator.toHttpException(new MaxNestingDepthExceededError(keyWithNul, 2, 1), RequestInputSurface.Body);
            const nulIndex = exception.message.indexOf(keyWithNul);

            expect(exception.message.charCodeAt(nulIndex + 1)).toBe(0);
        });
    });
});
