import { describe, expect, test } from "bun:test";

import { AppException } from "@voltis/modules/ExceptionHandling/AppException";
import { DomainException } from "@voltis/modules/ExceptionHandling/DomainException";
import { readConstructorName } from "@voltis/modules/ExceptionHandling/readConstructorName";
import { BadRequestException } from "@voltis/modules/Http/Exceptions/BadRequestException";
import { ConflictException } from "@voltis/modules/Http/Exceptions/ConflictException";
import { ForbiddenException } from "@voltis/modules/Http/Exceptions/ForbiddenException";
import { GoneException } from "@voltis/modules/Http/Exceptions/GoneException";
import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
import { InternalServerErrorException } from "@voltis/modules/Http/Exceptions/InternalServerErrorException";
import { MalformedBodyException } from "@voltis/modules/Http/Exceptions/MalformedBodyException";
import { NotFoundException } from "@voltis/modules/Http/Exceptions/NotFoundException";
import { ServiceUnavailableException } from "@voltis/modules/Http/Exceptions/ServiceUnavailableException";
import { TooManyRequestsException } from "@voltis/modules/Http/Exceptions/TooManyRequestsException";
import { UnauthorisedException } from "@voltis/modules/Http/Exceptions/UnauthorisedException";
import { InvalidCursorException } from "@voltis/modules/Pagination/Exceptions/InvalidCursorException";
import { ValidationException } from "@voltis/modules/Validation/Exceptions/ValidationException";

/**
 * Every framework-shipped exception class must carry a
 * `public static readonly displayName` that matches its source-
 * code class name. This is the minification-safe diagnostic name
 * `readConstructorName(...)` returns, used in:
 *
 *  - `DuplicateExceptionMappingError` (which exception clashed)
 *  - Exception-handler dispatch traces in `GlobalExceptionResolver`
 *  - `Controller.action` invocation errors in `ControllerActionInvoker`
 *
 * Without `displayName`, a minified production bundle collapses
 * `class.name` to a single letter and these diagnostic messages
 * become useless. With it, every framework error stays readable
 * end-to-end through `voltis build --minify`.
 *
 * The cases below pin the contract for every framework exception
 * class so a newly-added subclass without `displayName` surfaces
 * immediately rather than only manifesting as "exception class 'a'"
 * mystery output in production.
 */
describe("Framework exception classes — minification-safe displayName contract", () => {
    // String-key map of "expected display name" → constructor.
    // The test below iterates this map so adding a new exception
    // class is a one-line addition here — and a missing entry
    // surfaces as the suite's failure mode.
    const expectedDisplayNames: ReadonlyArray<readonly [string, { displayName?: string; name?: string }]> = [
        // ExceptionHandling — channel-agnostic bases
        ["AppException", AppException],
        ["DomainException", DomainException],

        // Validation — channel-agnostic concrete
        ["ValidationException", ValidationException],

        // Http — the base and the `HttpException` subclasses in the map.
        ["HttpException", HttpException],
        ["BadRequestException", BadRequestException],
        ["UnauthorisedException", UnauthorisedException],
        ["ForbiddenException", ForbiddenException],
        ["NotFoundException", NotFoundException],
        ["ConflictException", ConflictException],
        ["GoneException", GoneException],
        ["MalformedBodyException", MalformedBodyException],
        ["TooManyRequestsException", TooManyRequestsException],
        ["InternalServerErrorException", InternalServerErrorException],
        ["ServiceUnavailableException", ServiceUnavailableException],

        // Pagination — HttpException subclass
        ["InvalidCursorException", InvalidCursorException],
    ];

    for (const [expectedName, ExceptionClass] of expectedDisplayNames)
    {
        describe(expectedName, () => {
            test("declares `public static readonly displayName` matching its source-code class name", () => {
                // `displayName` is the property `readConstructorName`
                // checks first, and it survives minification because
                // it's a string literal, not an identifier. Pin the
                // exact string so a typo (e.g. a refactor that
                // renames the class but forgets to update the
                // literal) surfaces as a focused failure rather than
                // as "where did class 'a' come from?" later.
                expect(ExceptionClass.displayName).toBe(expectedName);
            });

            test("readConstructorName resolves to the displayName (not the potentially-mangled class.name)", () => {
                // The contract that actually matters in production:
                // whatever path framework code takes to render the
                // class identifier, it must come out as the
                // human-readable string. This test calls
                // `readConstructorName` directly so any future
                // change to its resolution logic (priority of
                // `displayName` vs `name` vs fallback) still
                // produces the right answer for these classes.
                expect(readConstructorName(ExceptionClass)).toBe(expectedName);
            });
        });
    }

    test("subclass displayName overrides the base class's displayName (static shadowing)", () => {
        // Subclasses use `static override readonly displayName` so
        // each concrete class has its own value. Pinned via a
        // representative example: HttpException.displayName is
        // "HttpException", BadRequestException.displayName is
        // "BadRequestException" — neither leaks into the other.
        expect(HttpException.displayName).toBe("HttpException");
        expect(BadRequestException.displayName).toBe("BadRequestException");
        expect(BadRequestException.displayName).not.toBe(HttpException.displayName);
    });
});
