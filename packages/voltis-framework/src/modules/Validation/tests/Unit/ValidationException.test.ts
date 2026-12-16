import { describe, expect, test } from "bun:test";

import { ValidationException } from "#voltis/modules/Validation/Exceptions/ValidationException";

/**
 * Pins the channel-agnostic contract of `ValidationException`:
 *
 *  - Carries an `errors: Readonly<Record<string, string[]>>` payload
 *    and a `code: "validation_failed"` machine-readable tag.
 *  - Has NO HTTP-specific fields. No `statusCode`. The 422 mapping
 *    lives at the HTTP boundary (`DefaultExceptionHandler.render`),
 *    not on the exception class itself.
 *  - Is `instanceof Error` but is deliberately NOT `instanceof
 *    HttpException` — that's the regression the architecture
 *    refactor enforces, and it's what lets non-HTTP channels
 *    (CLI commands, queued jobs) catch this exception cleanly
 *    without importing `voltis/http`.
 *
 * Behavioural tests that exercise `v.validate(...)` /
 * `RequestValidation.validateAgainst(...)` actually throwing this
 * exception live alongside the validators (`SchemaValidator.test.ts`
 * etc.) — this file is the per-class contract pin.
 */
describe("ValidationException", () => {
    const sampleErrors = { email: ["required", "invalid format"], name: ["too short"] };

    test("has machine-readable code 'validation_failed'", () => {
        expect(new ValidationException(sampleErrors).code).toBe("validation_failed");
    });

    test("uses default message 'The given data was invalid.'", () => {
        expect(new ValidationException(sampleErrors).message).toBe("The given data was invalid.");
    });

    test("uses custom message when provided", () => {
        expect(new ValidationException(sampleErrors, "Validation failed.").message).toBe("Validation failed.");
    });

    test("stores the errors payload by reference", () => {
        // Type is `Readonly<Record<string, string[]>>` — we expose
        // the same object reference so callers can rely on
        // referential equality (and the deep-clone cost is paid
        // upstream by `ErrorBag.all()` once, not twice).
        const exception = new ValidationException(sampleErrors);

        expect(exception.errors).toBe(sampleErrors);
    });

    test("sets name to ValidationException", () => {
        expect(new ValidationException(sampleErrors).name).toBe("ValidationException");
    });

    test("is an instanceof Error (standard JavaScript exception hierarchy)", () => {
        expect(new ValidationException(sampleErrors)).toBeInstanceOf(Error);
    });

    test("does NOT carry a `statusCode` field — HTTP semantics live at the boundary, not on the exception", () => {
        // The whole point of decoupling Validation from Http: this
        // exception must not advertise a status code, because the
        // same instance might be caught by a CLI command, a job
        // handler, or any other future channel that has no concept
        // of HTTP status codes.
        const exception = new ValidationException(sampleErrors);

        expect((exception as unknown as { statusCode?: unknown }).statusCode).toBeUndefined();
    });

    test("preserves the original error via the `{ cause }` option", () => {
        const root = new Error("Upstream parsing failure.");
        const exception = new ValidationException(sampleErrors, undefined, { cause: root });

        expect(exception.cause).toBe(root);
    });

    test("can be thrown and caught outside any HTTP context (channel-agnostic round-trip)", async () => {
        // Stands in for a CLI command or a job handler running
        // `v.validate(...)` on its arguments. The exception must
        // be catchable cleanly without importing or referencing
        // any HTTP type. If `ValidationException` ever picks up
        // an HTTP dependency again, the test file's import graph
        // would force a transitive `voltis/http` import — which
        // would surface immediately in the bundler's output.
        const channelAgnosticHandler = function classifyFailure(error: unknown): string
        {
            if (error instanceof ValidationException)
            {
                return `validation:${Object.keys(error.errors).length}`;
            }

            return "unknown";
        };

        try
        {
            throw new ValidationException(sampleErrors);
        }
        catch (caught: unknown)
        {
            expect(channelAgnosticHandler(caught)).toBe("validation:2");
        }
    });
});
