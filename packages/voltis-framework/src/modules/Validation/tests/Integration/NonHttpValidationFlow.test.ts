import { describe, expect, test } from "bun:test";

import { v } from "@voltis/modules/Validation/Helpers/v";
import { ValidationException } from "@voltis/modules/Validation/Exceptions/ValidationException";

/**
 * End-to-end pin that the validation pipeline works in a non-HTTP
 * context — i.e. that the architecture refactor decoupling
 * `ValidationException` from `voltis/http` actually holds.
 *
 * The validators (`v.validate`, `SchemaValidator.validate`,
 * `RequestValidation.validateAgainst`) used to throw an exception
 * imported from `@voltis/modules/Http/Exceptions/ValidationException`,
 * which extended `HttpException` and hardcoded a 422 status code.
 * That coupling meant a CLI command, a queued job, or any
 * non-HTTP caller that wanted to validate its input couldn't run
 * `v.validate` without dragging in HTTP semantics — and the wider
 * dependency graph would surface the coupling in any bundled
 * artifact.
 *
 * This test stands in for those non-HTTP callers. It imports only
 * from `voltis/validation` (no `voltis/http` reference anywhere)
 * and verifies a thrown `ValidationException` can be caught,
 * classified, and converted into channel-specific output (here:
 * a plain string formatter standing in for stderr) without ever
 * touching the HTTP module. If the coupling regressed, this file's
 * import graph would re-introduce a transitive HTTP dependency that
 * bundlers would surface immediately.
 */
describe("Validation works in non-HTTP contexts (channel-agnostic exception)", () => {
    test("v.validate(...) throws a ValidationException with the per-field errors map", async () => {
        const schema = v.schema({
            email: v.string().required().email(),
            name:  v.string().required().min(2),
        });

        let caught: unknown = null;

        try
        {
            await v.validate({ email: "not-an-email", name: "x" }, schema);
        }
        catch (error)
        {
            caught = error;
        }

        expect(caught).toBeInstanceOf(ValidationException);
        expect(caught).toBeInstanceOf(Error);

        if (caught instanceof ValidationException)
        {
            expect(caught.code).toBe("validation_failed");
            expect(caught.errors.email).toBeDefined();
            expect(caught.errors.name).toBeDefined();
        }
    });

    test("the thrown exception has NO HTTP status code (channel-agnostic contract)", async () => {
        // The exception class deliberately does not advertise a
        // status code — that's what unblocks non-HTTP callers.
        let caught: unknown = null;

        try
        {
            await v.validate({}, v.schema({ name: v.string().required() }));
        }
        catch (error)
        {
            caught = error;
        }

        expect(caught).toBeInstanceOf(ValidationException);
        expect((caught as unknown as { statusCode?: unknown }).statusCode).toBeUndefined();
    });

    test("a non-HTTP caller can format the exception for its own channel without touching voltis/http", async () => {
        // Stand-in for a CLI command's argument-validation step: the
        // caller catches ValidationException, formats the errors as
        // a stderr-style multi-line string, and returns an exit code.
        // The point is that none of this code imports from
        // `voltis/http` — the validation module is self-contained.
        function formatValidationForStderr(error: ValidationException): { exitCode: number; stderr: string }
        {
            const lines = Object.entries(error.errors).flatMap(function renderFieldLines([field, messages])
            {
                return messages.map(function renderLine(message)
                {
                    return `  ${field}: ${message}`;
                });
            });

            return {
                exitCode: 65, // EX_DATAERR — POSIX sysexits.h for invalid input data
                stderr: ["Validation failed.", ...lines].join("\n"),
            };
        }

        const schema = v.schema({
            email: v.string().required(),
            age:   v.number().required().between(0, 120),
        });

        let result: { exitCode: number; stderr: string } | null = null;

        try
        {
            await v.validate({ age: -1 }, schema);
        }
        catch (error)
        {
            if (error instanceof ValidationException)
            {
                result = formatValidationForStderr(error);
            }
        }

        expect(result).not.toBeNull();
        if (result !== null)
        {
            expect(result.exitCode).toBe(65);
            expect(result.stderr).toContain("Validation failed.");
            expect(result.stderr).toContain("email:");
            expect(result.stderr).toContain("age:");
        }
    });

    test("validateWithoutThrow returns a discriminated result without ever throwing — clean for pre-flight checks", async () => {
        // The non-throwing counterpart is the more common pattern
        // in non-HTTP callers (a CLI command typically wants to
        // print every error, not abort on the first). Pinned here
        // alongside the throwing path so both entry points are
        // proven channel-agnostic.
        const schema = v.schema({
            email: v.string().required().email(),
        });

        const result = await v.validateWithoutThrow({ email: "not-an-email" }, schema);

        expect(result.success).toBe(false);
        if (!result.success)
        {
            expect(result.errors.first().email).toBeDefined();
        }
    });
});
