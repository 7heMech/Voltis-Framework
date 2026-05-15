import { describe, expect, test } from "bun:test";

import { ZonedDateTime } from "voltis/datetime";
import { InvalidIsoStringError } from "@voltis/modules/DateTime/Errors/InvalidIsoStringError";

describe("ZonedDateTime.tryFromIso — Result contract integrity", () =>
{
    // Regression: `IsoPatterns.zonedDateTime` accepts any bracket zone
    // suffix matching `[A-Za-z][A-Za-z0-9_+\-./]*` — a *shape* check,
    // not IANA membership. Inputs like '...+00:00[Not/Real]' passed
    // regex validation but threw `InvalidZoneError` uncaught from
    // Luxon when `fromInstant` resolved the zone — crashing the
    // request handler instead of producing a normal validation
    // rejection.
    //
    // The same path was also used by `ZonedDateTimeField.coerceInput`
    // and `parseStringBound`, so the leak surfaced through the
    // validator layer too. Fixing `tryFromIso` itself (the cleaner
    // fix recommended by the reviewer) repairs both code paths in
    // one place. This block pins the contract.

    test("rejects unrecognised IANA zone in bracket suffix — never throws uncaught", () =>
    {
        const result = ZonedDateTime.tryFromIso("2024-01-01T12:00:00+00:00[Not/Real]");

        expect(result.isError()).toBe(true);
        if (result.isError())
        {
            expect(result.error).toBeInstanceOf(InvalidIsoStringError);
        }
    });

    test("rejects nonsense zone with valid offset (e.g. [Bogus/Zone])", () =>
    {
        const result = ZonedDateTime.tryFromIso("2024-01-01T12:00:00+00:00[Bogus/Zone]");

        expect(result.isError()).toBe(true);
    });

    test("does not let exceptions escape — `.isOk()` is safe to call", () =>
    {
        // The original crash happened *before* the return statement
        // — branching on `.isOk()` was meaningless because control
        // never reached it. Probe the boundary directly.
        expect(() =>
        {
            const result = ZonedDateTime.tryFromIso("2024-01-01T12:00:00+00:00[Definitely/NotReal]");
            result.isOk();
        }).not.toThrow();
    });

    test("rejects out-of-range time fields (hour 25)", () =>
    {
        const result = ZonedDateTime.tryFromIso("2024-01-01T25:00:00+00:00");

        expect(result.isError()).toBe(true);
    });

    test("rejects out-of-range minute (60)", () =>
    {
        const result = ZonedDateTime.tryFromIso("2024-01-01T00:60:00+00:00");

        expect(result.isError()).toBe(true);
    });

    test("the error message names the offending bracket zone", () =>
    {
        const result = ZonedDateTime.tryFromIso("2024-01-01T12:00:00+00:00[Not/Real]");

        expect(result.isError()).toBe(true);
        if (result.isError())
        {
            expect(result.error.message).toContain("Not/Real");
        }
    });

    test("preserves the underlying InvalidZoneError as the cause chain", () =>
    {
        const result = ZonedDateTime.tryFromIso("2024-01-01T12:00:00+00:00[Not/Real]");

        expect(result.isError()).toBe(true);
        if (result.isError())
        {
            // The InvalidZoneError thrown by Luxon survives as the
            // cause so diagnostic tooling (report() loggers, error
            // chain renderers) can surface the underlying reason.
            expect(result.error.cause).toBeDefined();
        }
    });

    test("accepts a valid IANA zone in the bracket suffix", () =>
    {
        const result = ZonedDateTime.tryFromIso("2024-01-01T12:00:00+00:00[Europe/London]");

        expect(result.isOk()).toBe(true);
        if (result.isOk())
        {
            expect(result.value.zone).toBe("Europe/London");
        }
    });

    test("accepts ISO 8601 with offset and no bracket suffix (defaults to UTC)", () =>
    {
        const result = ZonedDateTime.tryFromIso("2024-01-01T12:00:00+00:00");

        expect(result.isOk()).toBe(true);
        if (result.isOk())
        {
            expect(result.value.zone).toBe("UTC");
        }
    });
});

describe("ZonedDateTime.fromIso — throwing variant", () =>
{
    test("throws InvalidIsoStringError on an unknown bracket zone", () =>
    {
        expect(() => ZonedDateTime.fromIso("2024-01-01T12:00:00+00:00[Not/Real]")).toThrow(InvalidIsoStringError);
    });

    test("still parses a valid ISO zoned datetime successfully", () =>
    {
        const zoned = ZonedDateTime.fromIso("2024-05-09T13:45:30+01:00[Europe/London]");

        expect(zoned.year).toBe(2024);
        expect(zoned.month).toBe(5);
        expect(zoned.day).toBe(9);
        expect(zoned.zone).toBe("Europe/London");
    });
});
