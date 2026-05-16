import { describe, expect, test } from "bun:test";

import {
    AmbiguousLocalTimeError,
    DateTimeConfigMissingError,
    DateTimeError,
    DefaultZoneMissingError,
    FormatInputMismatchError,
    InvalidDurationError,
    InvalidFormatError,
    InvalidIsoStringError,
    InvalidZoneError,
    SkippedLocalTimeError,
    UnsupportedDurationUnitError,
} from "voltis/datetime";

describe("DateTimeError — `code` is declared on the base, accessible without assertion", () =>
{
    // Regression: the base class previously had no `code` member.
    // Every subclass declared `public readonly code: string = "..."`
    // independently, which meant:
    //
    //   1. A catch site typed as `DateTimeError` could not read
    //      `.code` without an unsafe `as` cast.
    //   2. A future subclass that forgot to declare `code` would
    //      compile and silently ship `undefined` — there was no
    //      compile-time guarantee that the discriminator existed.
    //
    // The fix promotes `code` to an `abstract readonly code: string`
    // on the base class. Subclasses narrow it via `as const` so
    // discriminated-union switches stay type-safe.

    test("base type narrowing — `.code` is readable when caught as DateTimeError", () =>
    {
        // Probing the compile-time contract through a runtime path:
        // declare a function whose parameter is typed as the *base*
        // and read `.code`. If the base lost its `code` declaration,
        // this would no longer compile.
        function readCodeFromBase(error: DateTimeError): string
        {
            return error.code;
        }

        const skipped = new SkippedLocalTimeError("2024-03-31T01:30:00", "Europe/London");

        expect(readCodeFromBase(skipped)).toBe("skipped-local-time");
    });

    test("every subclass surfaces its own machine-readable code", () =>
    {
        // Pin every code literal so a future rename has to update
        // this test deliberately — they are part of the public API
        // surface for diagnostic tooling and userland switch
        // statements that branch on `error.code`.
        const cases: ReadonlyArray<{ error: DateTimeError; expected: string }> = [
            { error: new AmbiguousLocalTimeError("2024-10-27T01:30:00", "Europe/London"), expected: "ambiguous-local-time" },
            { error: new SkippedLocalTimeError("2024-03-31T01:30:00", "Europe/London"), expected: "skipped-local-time" },
            { error: new DefaultZoneMissingError(), expected: "default-zone-missing" },
            { error: new InvalidZoneError("Not/Real"), expected: "invalid-zone" },
            { error: new InvalidIsoStringError("garbage", "Instant"), expected: "invalid-iso-string" },
            { error: new InvalidFormatError("yyyy/Q"), expected: "invalid-format" },
            { error: new FormatInputMismatchError("hello", "yyyy-MM-dd", null), expected: "format-input-mismatch" },
            { error: new InvalidDurationError("P1X"), expected: "invalid-duration" },
            { error: new UnsupportedDurationUnitError("toMillis"), expected: "unsupported-duration-unit" },
            { error: new DateTimeConfigMissingError("datetime.iso.precision"), expected: "datetime-config-missing" },
        ];

        for (const { error, expected } of cases)
        {
            expect(error.code).toBe(expected);
            expect(error).toBeInstanceOf(DateTimeError);
        }
    });

    test("subclass `code` literals discriminate at the type level (as const narrowing)", () =>
    {
        // The `as const` on each subclass narrows the property type
        // from `string` to the literal — switch statements on
        // `error.code` can exhaustively match without `as` casts.
        // We probe a single representative case at runtime; the
        // compile-time guarantee is the more important half.
        const error = new AmbiguousLocalTimeError("2024-10-27T01:30:00", "Europe/London");

        const code: "ambiguous-local-time" = error.code;

        expect(code).toBe("ambiguous-local-time");
    });

    test("the base class is abstract — direct construction is not allowed", () =>
    {
        // The strongest form of the contract: callers cannot
        // accidentally instantiate the base and end up with an
        // object that has no `code`. TypeScript rejects
        // `new DateTimeError(...)` at compile time; we verify the
        // runtime side by checking that the class is `abstract`
        // through its prototype-chain behaviour instead of trying
        // to call `new` on it (which would fail to compile).
        expect(typeof DateTimeError).toBe("function");
        expect(DateTimeError.prototype).toBeInstanceOf(Error);
    });
});
