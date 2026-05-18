import { describe, expect, test } from "bun:test";

import { InvalidHttpDateError } from "@voltis/modules/DateTime/Errors/InvalidHttpDateError";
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

    test("rejects an out-of-range day-of-month (Nov 32 — no November has 32 days)", () =>
    {
        // Strict calendar validation: `Date.UTC(1994, 10, 32)` would
        // silently roll to Dec 2, but `LocalDate.of(1994, 11, 32)`
        // rejects with RangeError and the parser propagates that as
        // Result.error. Pin the rejection so a future relaxation of
        // the field-range check can't re-open the silent-overflow
        // bug.
        const result = HttpDateParser.tryParse("Sun, 32 Nov 1994 08:49:37 GMT");

        expect(result.isError()).toBe(true);
        if (result.isError())
        {
            expect(result.error).toBeInstanceOf(InvalidHttpDateError);
        }
    });

    test("rejects day-of-month 00 (the lower-boundary case)", () =>
    {
        const result = HttpDateParser.tryParse("Sun, 00 Nov 1994 08:49:37 GMT");

        expect(result.isError()).toBe(true);
    });

    test("rejects a Feb-30 input — calendar-aware validation, not just numeric range", () =>
    {
        // No February has 30 days in any year. The validation must
        // be calendar-aware (delegated to LocalDate.of) rather than
        // a simple 1-31 numeric check.
        const result = HttpDateParser.tryParse("Mon, 30 Feb 1994 08:49:37 GMT");

        expect(result.isError()).toBe(true);
    });

    test("rejects Feb 29 in a non-leap year", () =>
    {
        // 1994 is not a leap year — Feb 29 does not exist. A purely
        // numeric range check would accept this; the LocalDate.of
        // delegation makes it leap-year aware.
        const result = HttpDateParser.tryParse("Tue, 29 Feb 1994 08:49:37 GMT");

        expect(result.isError()).toBe(true);
    });

    test("accepts Feb 29 in a leap year (2024)", () =>
    {
        // The companion happy path — 2024 IS a leap year, so Feb 29
        // is a real date. Pinning the accept side guards against a
        // regression that over-tightened the day-of-month bound to
        // 28 for all February inputs.
        const result = HttpDateParser.tryParse("Thu, 29 Feb 2024 12:00:00 GMT");

        expect(result.isOk()).toBe(true);
        if (result.isOk())
        {
            expect(result.value.toEpochMilliseconds()).toBe(Date.UTC(2024, 1, 29, 12, 0, 0));
        }
    });

    test("rejects hour 24 (no 24:00:00 convention in HTTP dates)", () =>
    {
        // The clock fields are 0-23 / 0-59 / 0-59. Some legacy
        // systems use 24:00:00 to mean midnight-end-of-day; HTTP
        // dates do not, and the framework's strict reading matches
        // the LocalTime contract.
        const result = HttpDateParser.tryParse("Sun, 06 Nov 1994 24:00:00 GMT");

        expect(result.isError()).toBe(true);
    });

    test("rejects minute 60", () =>
    {
        const result = HttpDateParser.tryParse("Sun, 06 Nov 1994 08:60:00 GMT");

        expect(result.isError()).toBe(true);
    });

    test("rejects second 60 (no leap-second support — JS Date doesn't carry them)", () =>
    {
        // RFC 7231 §7.1.1.1 nominally permits second=60 for leap
        // seconds, but JavaScript's Date type doesn't represent
        // them — there's no faithful way to round-trip such an
        // input, so the framework rejects rather than silently
        // shifting the value by a second.
        const result = HttpDateParser.tryParse("Sun, 06 Nov 1994 08:49:60 GMT");

        expect(result.isError()).toBe(true);
    });

    test("accepts the canonical end-of-day boundary 23:59:59", () =>
    {
        // The upper bound of each clock field. Pinning the accept
        // side prevents a regression that tightened to 23:59:58 or
        // similar.
        const result = HttpDateParser.tryParse("Sun, 06 Nov 1994 23:59:59 GMT");

        expect(result.isOk()).toBe(true);
        if (result.isOk())
        {
            expect(result.value.toEpochMilliseconds()).toBe(Date.UTC(1994, 10, 6, 23, 59, 59));
        }
    });

    test("accepts the canonical start-of-day boundary 00:00:00", () =>
    {
        const result = HttpDateParser.tryParse("Sun, 06 Nov 1994 00:00:00 GMT");

        expect(result.isOk()).toBe(true);
        if (result.isOk())
        {
            expect(result.value.toEpochMilliseconds()).toBe(Date.UTC(1994, 10, 6, 0, 0, 0));
        }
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
            expect(result.error).toBeInstanceOf(InvalidHttpDateError);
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

    test("rejects out-of-range day-of-month in the RFC 850 slot", () =>
    {
        // The strict-validation contract is uniform across formats —
        // RFC 850 inputs that overflow the calendar must reject too,
        // not just IMF-fixdate inputs.
        const result = HttpDateParser.tryParse("Sunday, 32-Nov-94 08:49:37 GMT");

        expect(result.isError()).toBe(true);
    });

    test("rejects Feb 29 in a non-leap-year RFC 850 input", () =>
    {
        // 1994 (windowed from '94) is not a leap year.
        const result = HttpDateParser.tryParse("Tuesday, 29-Feb-94 08:49:37 GMT");

        expect(result.isError()).toBe(true);
    });

    test("rejects out-of-range hour in the RFC 850 slot", () =>
    {
        const result = HttpDateParser.tryParse("Sunday, 06-Nov-94 25:00:00 GMT");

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

    test("rejects out-of-range day-of-month in the asctime slot", () =>
    {
        // The asctime day field is space-padded — `32` is two digits
        // with no leading space. The strict-validation contract
        // applies regardless of the padding form.
        const result = HttpDateParser.tryParse("Sun Nov 32 08:49:37 1994");

        expect(result.isError()).toBe(true);
    });

    test("rejects out-of-range second in the asctime slot", () =>
    {
        const result = HttpDateParser.tryParse("Sun Nov  6 08:49:60 1994");

        expect(result.isError()).toBe(true);
    });
});

describe("HttpDateParser.tryParse — strict validation closes the silent-overflow attack surface", () =>
{
    // Security-flavoured pin. Before strict validation landed, the
    // parser silently rolled out-of-range fields via Date.UTC's
    // overflow behaviour:
    //
    //   "Sun, 32 Nov 1994 08:49:37 GMT"   → Dec 2 1994 (real Instant)
    //   "Sun, 06 Nov 1994 25:00:00 GMT"   → Nov 7 1994 01:00:00
    //   "Mon, 30 Feb 1994 08:49:37 GMT"   → Mar 2 1994 (real Instant)
    //
    // Caller-controlled HTTP headers (If-Modified-Since,
    // If-Unmodified-Since, Last-Modified echo) reach this parser, so
    // a malformed value silently producing a *different* valid
    // Instant let a peer shift the comparison anchor of conditional-
    // cache logic by hours or days without the request looking
    // malformed. The strict validation guarantees every accepted
    // Instant exactly matches the wall-clock fields the input named —
    // an attacker can no longer launder a different value through
    // overflow.

    test("a malformed day-of-month does NOT produce a rolled-over Instant", () =>
    {
        // The "Nov 32" overflow target under the old code was Dec 2.
        // Pin that the parser no longer returns ANY Instant for this
        // input — neither the rolled value nor any other.
        const result = HttpDateParser.tryParse("Sun, 32 Nov 1994 08:49:37 GMT");

        expect(result.isError()).toBe(true);

        // Belt-and-braces: even if a future refactor accidentally
        // re-introduced overflow, the rolled value (Dec 2 1994
        // 08:49:37 UTC) must NOT equal whatever the parser produces.
        // Asserting that the result is Result.error forbids any
        // Instant from being returned; we leave the rolled-value
        // probe below for documentary completeness.
        const rolledValueUnderOldBug = Date.UTC(1994, 11, 2, 8, 49, 37);
        if (result.isOk())
        {
            expect(result.value.toEpochMilliseconds()).not.toBe(rolledValueUnderOldBug);
        }
    });

    test("a malformed hour does NOT produce a rolled-over Instant on the following day", () =>
    {
        // "25:00:00" under the old overflow would have rolled to
        // the next day at 01:00:00. Strict validation rejects the
        // input outright.
        const result = HttpDateParser.tryParse("Sun, 06 Nov 1994 25:00:00 GMT");

        expect(result.isError()).toBe(true);

        const rolledValueUnderOldBug = Date.UTC(1994, 10, 7, 1, 0, 0);
        if (result.isOk())
        {
            expect(result.value.toEpochMilliseconds()).not.toBe(rolledValueUnderOldBug);
        }
    });

    test("a malformed Feb-30 does NOT produce a rolled-over March Instant", () =>
    {
        // The "Feb 30" overflow rolled to March 2 (in 1994). A peer
        // sending `If-Modified-Since: Mon, 30 Feb 1994 ...` could
        // previously coerce the parser into a March 2 comparison
        // anchor; strict validation blocks that path.
        const result = HttpDateParser.tryParse("Mon, 30 Feb 1994 08:49:37 GMT");

        expect(result.isError()).toBe(true);

        const rolledValueUnderOldBug = Date.UTC(1994, 2, 2, 8, 49, 37);
        if (result.isOk())
        {
            expect(result.value.toEpochMilliseconds()).not.toBe(rolledValueUnderOldBug);
        }
    });

    test("strict rejection is uniform across all three accepted wire formats", () =>
    {
        // The validation runs after format dispatch, so each of the
        // three branches inherits the contract identically. A
        // future refactor that moved validation into one branch only
        // would re-open the attack surface on the other two — this
        // test pins all three at once.
        const imfFixdateOverflow = HttpDateParser.tryParse("Sun, 32 Nov 1994 08:49:37 GMT");
        const rfc850Overflow = HttpDateParser.tryParse("Sunday, 32-Nov-94 08:49:37 GMT");
        const asctimeOverflow = HttpDateParser.tryParse("Sun Nov 32 08:49:37 1994");

        expect(imfFixdateOverflow.isError()).toBe(true);
        expect(rfc850Overflow.isError()).toBe(true);
        expect(asctimeOverflow.isError()).toBe(true);
    });

    test("the rejection surfaces the documented format-hint error so the caller can respond with 400 Bad Request", () =>
    {
        // The middleware layer translates the Result.error into an
        // HTTP-visible response. Pinning that the error type
        // remains `InvalidIsoStringError` (with the format-hint
        // message) means a downstream handler can rely on the type
        // discrimination to decide between 400 (parse error) and
        // 5xx (server error) responses.
        const result = HttpDateParser.tryParse("Sun, 32 Nov 1994 08:49:37 GMT");

        expect(result.isError()).toBe(true);
        if (result.isError())
        {
            expect(result.error).toBeInstanceOf(InvalidHttpDateError);
            expect(result.error.message).toContain("IMF-fixdate");
        }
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
    test("throws InvalidHttpDateError on malformed input", () =>
    {
        // The throwing variant exists for call sites where the caller
        // knows the input came from a trusted source and a malformed
        // value is exceptional. Validator callers use `tryParse`.
        expect(() => HttpDateParser.parse("garbage")).toThrow(InvalidHttpDateError);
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

describe("HttpDateParser.tryParse — deliberate interop laxities", () =>
{
    // Pins deliberate tolerance and strictness choices that the RFC
    // either leaves to the recipient or that a reasonable contributor
    // might tighten or loosen by accident. Each test names the
    // rationale so a future maintainer reading the failure knows why
    // the behaviour is the way it is and what they'd be breaking by
    // changing it.

    test("accepts a date with the wrong day-of-week (real servers send wrong DOWs; receivers must be tolerant)", () =>
    {
        // 1994-11-06 was a Sunday, not a Monday. RFC 7231 §7.1.1.1
        // encourages recipients to be robust in parsing; many real
        // origin servers and caches generate the wrong day-of-week
        // (the most famous source is mis-formatted Date headers from
        // older cache implementations). Rejecting on DOW mismatch
        // would break interop with a meaningful chunk of the live
        // web. Strict calendar/clock validation already catches the
        // actually-dangerous overflow cases — the DOW field is
        // advisory by comparison.
        const result = HttpDateParser.tryParse("Mon, 06 Nov 1994 08:49:37 GMT");

        expect(result.isOk()).toBe(true);
        if (result.isOk())
        {
            // The Instant tracks the *date* the input names, ignoring
            // the wrong DOW label. A peer cannot launder a different
            // moment through the DOW field.
            expect(result.value.toEpochMilliseconds()).toBe(RFC_REFERENCE_EPOCH_MILLISECONDS);
        }
    });

    test("rejects lowercase 'gmt' — the literal zone marker is case-sensitive in the wire grammar", () =>
    {
        // RFC 7231 §7.1.1.1 fixes the trailing token as the literal
        // 'GMT'. The framework's strict reading rejects 'gmt' (and
        // any other casing). A future relaxation would expand the
        // accepted surface; pinning this rejection means the
        // expansion has to be a deliberate, reviewed change.
        const result = HttpDateParser.tryParse("Sun, 06 Nov 1994 08:49:37 gmt");

        expect(result.isError()).toBe(true);
    });

    test("rejects leading or trailing whitespace — the wire grammar pins exact spacing", () =>
    {
        // RFC 7231 §7.1.1.1: "MUST NOT include additional whitespace
        // beyond that specifically included as SP in the grammar."
        // `Headers.get(name)` already strips outer whitespace in
        // browsers and Bun, but a directly-supplied input still
        // hits this branch. Pinning both sides covers a regression
        // that loosened the regex anchors.
        expect(HttpDateParser.tryParse(" Sun, 06 Nov 1994 08:49:37 GMT").isError()).toBe(true);
        expect(HttpDateParser.tryParse("Sun, 06 Nov 1994 08:49:37 GMT ").isError()).toBe(true);
    });
});

describe("HttpDateParser.tryParse — year 0-99 round-trip (Date.UTC two-digit-year quirk)", () =>
{
    // Companion to the equivalent describe block in `Instant.test.ts`.
    // The corruption originates in `Date.UTC`; the adapter rerouted
    // years 0-99 through `setUTCFullYear` to close the hole. These
    // tests pin the HTTP-Date end of the surface so the parser-side
    // round-trip cannot quietly regress.

    test("year 0001 parses to year 1, not 1901 (the silent-corruption target)", () =>
    {
        // Before the adapter fix, `Date.UTC(1, 10, 6, 8, 49, 37)`
        // silently produced epoch -2150723423000 — November 1901.
        // A peer-controlled If-Modified-Since header could therefore
        // anchor a cache comparison to a date 1900 years off. The
        // parser now returns the literal year-1 instant.
        const result = HttpDateParser.tryParse("Sat, 06 Nov 0001 08:49:37 GMT");

        expect(result.isOk()).toBe(true);
        if (result.isOk())
        {
            const reconstructed = new Date(result.value.toEpochMilliseconds()).toISOString();
            expect(reconstructed).toBe("0001-11-06T08:49:37.000Z");
        }
    });

    test("year 0099 parses to year 99, not 1999 (upper end of the quirk band)", () =>
    {
        const result = HttpDateParser.tryParse("Fri, 06 Nov 0099 08:49:37 GMT");

        expect(result.isOk()).toBe(true);
        if (result.isOk())
        {
            const reconstructed = new Date(result.value.toEpochMilliseconds()).toISOString();
            expect(reconstructed).toBe("0099-11-06T08:49:37.000Z");
        }
    });
});
