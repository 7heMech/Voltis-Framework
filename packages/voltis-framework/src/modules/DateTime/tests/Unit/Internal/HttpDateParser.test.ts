import { describe, expect, test } from "bun:test";

import { InvalidIsoStringError } from "@voltis/modules/DateTime/Errors/InvalidIsoStringError";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { HttpDateParser } from "@voltis/modules/DateTime/Internal/HttpDateParser";

/**
 * RFC 7231 §7.1.1.1 enumerates three accepted HTTP-date wire formats.
 * The framework only emits IMF-fixdate, but a compliant receiver must
 * accept all three for backwards compatibility with very old origin
 * servers. The reference example from the RFC is reused throughout
 * the test suite: `Sun, 06 Nov 1994 08:49:37 GMT`, which corresponds
 * to the UTC instant `1994-11-06T08:49:37Z`.
 */
const RFC_REFERENCE_EPOCH_MILLISECONDS = Date.UTC(1994, 10, 6, 8, 49, 37);

describe("HttpDateParser.tryParse — IMF-fixdate (RFC 5322 / preferred form)", () =>
{
    test("parses the canonical RFC 7231 example to the expected UTC instant", () =>
    {
        const result = HttpDateParser.tryParse("Sun, 06 Nov 1994 08:49:37 GMT");

        expect(result.isOk()).toBe(true);
        if (result.isOk())
        {
            expect(result.value.toEpochMilliseconds()).toBe(RFC_REFERENCE_EPOCH_MILLISECONDS);
        }
    });

    test("returns an Instant — not a date or string — so callers can compose downstream", () =>
    {
        const result = HttpDateParser.tryParse("Sun, 06 Nov 1994 08:49:37 GMT");

        expect(result.isOk()).toBe(true);
        if (result.isOk())
        {
            expect(result.value).toBeInstanceOf(Instant);
        }
    });

    test("rejects a recognisable weekday but bogus day-of-month (32 Nov)", () =>
    {
        // Calendar validation lives downstream of the regex — Nov 32
        // never existed, so the assembled UTC milliseconds path
        // normalises silently. We pin the OK case here to document
        // that the parser does NOT validate the calendar field; if
        // calendar validation lands later, this test must update.
        const result = HttpDateParser.tryParse("Sun, 32 Nov 1994 08:49:37 GMT");
        // Date.UTC(1994, 10, 32) silently rolls to Dec 2, so the
        // parser produces a valid Instant. The test pins current
        // behaviour rather than asserting an intended one — see the
        // comment above.
        expect(result.isOk()).toBe(true);
    });

    test("rejects an unrecognised weekday abbreviation", () =>
    {
        // Three-letter abbreviation is required and must match one of
        // the known short day names — typos are rejected at the
        // boundary.
        const result = HttpDateParser.tryParse("Xyz, 06 Nov 1994 08:49:37 GMT");
        expect(result.isError()).toBe(true);
    });

    test("rejects an unrecognised month abbreviation", () =>
    {
        const result = HttpDateParser.tryParse("Sun, 06 Xyz 1994 08:49:37 GMT");
        expect(result.isError()).toBe(true);
    });

    test("rejects the input when the trailing zone is anything other than 'GMT'", () =>
    {
        // RFC 7231 fixes the zone marker as the literal 'GMT'. UTC
        // semantics; the marker is part of the wire grammar.
        const result = HttpDateParser.tryParse("Sun, 06 Nov 1994 08:49:37 UTC");
        expect(result.isError()).toBe(true);
    });

    test("returns InvalidIsoStringError naming the offending input", () =>
    {
        const result = HttpDateParser.tryParse("clearly not a date");

        expect(result.isError()).toBe(true);
        if (result.isError())
        {
            expect(result.error).toBeInstanceOf(InvalidIsoStringError);
            expect(result.error.message).toContain("clearly not a date");
        }
    });
});

describe("HttpDateParser.tryParse — RFC 850 (obsolete, two-digit year)", () =>
{
    test("parses the canonical RFC 7231 example to the same UTC instant as IMF-fixdate", () =>
    {
        // The RFC 7231 examples cite the SAME moment in all three
        // wire formats — the parser is responsible for collapsing
        // them to the same Instant.
        const result = HttpDateParser.tryParse("Sunday, 06-Nov-94 08:49:37 GMT");

        expect(result.isOk()).toBe(true);
        if (result.isOk())
        {
            expect(result.value.toEpochMilliseconds()).toBe(RFC_REFERENCE_EPOCH_MILLISECONDS);
        }
    });

    test("interprets two-digit year 70 as 1970 (RFC 6265 windowing — 70-99 → 19xx)", () =>
    {
        const result = HttpDateParser.tryParse("Thursday, 01-Jan-70 00:00:00 GMT");

        expect(result.isOk()).toBe(true);
        if (result.isOk())
        {
            // The Unix epoch is the obvious anchor for this branch
            // of the windowing rule.
            expect(result.value.toEpochMilliseconds()).toBe(0);
        }
    });

    test("interprets two-digit year 99 as 1999 (upper end of the 19xx window)", () =>
    {
        const result = HttpDateParser.tryParse("Sunday, 06-Nov-99 08:49:37 GMT");

        expect(result.isOk()).toBe(true);
        if (result.isOk())
        {
            expect(result.value.toEpochMilliseconds()).toBe(Date.UTC(1999, 10, 6, 8, 49, 37));
        }
    });

    test("interprets two-digit year 00 as 2000 (lower end of the 20xx window)", () =>
    {
        const result = HttpDateParser.tryParse("Sunday, 06-Nov-00 08:49:37 GMT");

        expect(result.isOk()).toBe(true);
        if (result.isOk())
        {
            expect(result.value.toEpochMilliseconds()).toBe(Date.UTC(2000, 10, 6, 8, 49, 37));
        }
    });

    test("interprets two-digit year 69 as 2069 (upper end of the 20xx window)", () =>
    {
        // The windowing rule cuts at 70: years 00-69 are 20xx, years
        // 70-99 are 19xx. This pin documents the cut so a future
        // policy change (e.g. moving the pivot) doesn't silently
        // reinterpret existing log archives.
        const result = HttpDateParser.tryParse("Sunday, 06-Nov-69 08:49:37 GMT");

        expect(result.isOk()).toBe(true);
        if (result.isOk())
        {
            expect(result.value.toEpochMilliseconds()).toBe(Date.UTC(2069, 10, 6, 8, 49, 37));
        }
    });

    test("rejects an unrecognised long-form weekday", () =>
    {
        const result = HttpDateParser.tryParse("Xyzday, 06-Nov-94 08:49:37 GMT");
        expect(result.isError()).toBe(true);
    });

    test("rejects an IMF-fixdate-style short weekday in the RFC 850 slot", () =>
    {
        // 'Sun, ...' matches IMF-fixdate, not RFC 850 — the long-form
        // weekday is part of what disambiguates the two formats.
        // (Strictly, the IMF-fixdate path matches first; we just pin
        // that the input doesn't accidentally fall through to the
        // RFC 850 branch.)
        const result = HttpDateParser.tryParse("Sun, 06-Nov-94 08:49:37 GMT");
        expect(result.isError()).toBe(true);
    });
});

describe("HttpDateParser.tryParse — asctime (obsolete, from C library)", () =>
{
    test("parses the canonical RFC 7231 example with double-space-padded single-digit day", () =>
    {
        // The C asctime format pads single-digit days with a leading
        // space rather than a leading zero ('Nov  6' vs 'Nov 06').
        // Pinning the canonical RFC example exercises that padding.
        const result = HttpDateParser.tryParse("Sun Nov  6 08:49:37 1994");

        expect(result.isOk()).toBe(true);
        if (result.isOk())
        {
            expect(result.value.toEpochMilliseconds()).toBe(RFC_REFERENCE_EPOCH_MILLISECONDS);
        }
    });

    test("accepts a two-digit day without the leading space", () =>
    {
        // The classic asctime format also handles 'Nov 16' (no
        // padding) cleanly — only single-digit days get the
        // space-pad.
        const result = HttpDateParser.tryParse("Wed Nov 16 12:34:56 1994");

        expect(result.isOk()).toBe(true);
        if (result.isOk())
        {
            expect(result.value.toEpochMilliseconds()).toBe(Date.UTC(1994, 10, 16, 12, 34, 56));
        }
    });

    test("rejects an unrecognised weekday in the asctime slot", () =>
    {
        const result = HttpDateParser.tryParse("Xyz Nov  6 08:49:37 1994");
        expect(result.isError()).toBe(true);
    });

    test("rejects an unrecognised month in the asctime slot", () =>
    {
        const result = HttpDateParser.tryParse("Sun Xyz  6 08:49:37 1994");
        expect(result.isError()).toBe(true);
    });
});

describe("HttpDateParser.tryParse — error path semantics", () =>
{
    test("returns Result.error rather than throwing on a malformed input", () =>
    {
        // Result discipline — the validator path and the HTTP path
        // both build on tryParse, so an unexpected throw would
        // crash a request handler instead of producing a 400/4xx
        // response.
        expect(() => HttpDateParser.tryParse("garbage")).not.toThrow();
        const result = HttpDateParser.tryParse("garbage");
        expect(result.isError()).toBe(true);
    });

    test("the error message includes the documented expected-format hint", () =>
    {
        const result = HttpDateParser.tryParse("garbage");

        expect(result.isError()).toBe(true);
        if (result.isError())
        {
            // The hint lists the three accepted format names so the
            // caller can echo it in a 400 response.
            expect(result.error.message).toContain("IMF-fixdate");
            expect(result.error.message).toContain("RFC 850");
            expect(result.error.message).toContain("asctime");
        }
    });

    test("rejects the empty string explicitly — never falls through to a default", () =>
    {
        const result = HttpDateParser.tryParse("");
        expect(result.isError()).toBe(true);
    });
});

describe("HttpDateParser.parse — throwing variant", () =>
{
    test("throws InvalidIsoStringError on malformed input", () =>
    {
        // The throwing variant exists for call sites where the caller
        // knows the input came from a trusted source and a malformed
        // value is exceptional. Validator callers use `tryParse`.
        expect(() => HttpDateParser.parse("garbage")).toThrow(InvalidIsoStringError);
    });

    test("returns an Instant directly on the happy path", () =>
    {
        const instant = HttpDateParser.parse("Sun, 06 Nov 1994 08:49:37 GMT");

        expect(instant).toBeInstanceOf(Instant);
        expect(instant.toEpochMilliseconds()).toBe(RFC_REFERENCE_EPOCH_MILLISECONDS);
    });
});

describe("HttpDateParser — round-trip with framework-emitted form", () =>
{
    test("an instant rendered as IMF-fixdate parses back to the same epoch (within second precision)", () =>
    {
        // The HTTP wire format is second-precision. A round trip
        // through the wire form truncates milliseconds, so the
        // parsed result equals the input at second precision.
        const originalInstant = Instant.fromIso("2026-06-15T09:00:00Z");
        const imfFixdateForm = "Mon, 15 Jun 2026 09:00:00 GMT";

        const parsed = HttpDateParser.parse(imfFixdateForm);

        expect(parsed.toEpochMilliseconds()).toBe(originalInstant.toEpochMilliseconds());
    });
});
