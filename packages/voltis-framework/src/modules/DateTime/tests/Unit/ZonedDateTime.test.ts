import { describe, expect, test } from "bun:test";

import { type IanaTimeZone, Instant, InvalidZoneError, ZonedDateTime } from "voltis/datetime";
import { InvalidIsoStringError } from "@voltis/modules/DateTime/Errors/InvalidIsoStringError";

const UTC: IanaTimeZone = "UTC" as IanaTimeZone;
const LONDON: IanaTimeZone = "Europe/London" as IanaTimeZone;
const LORD_HOWE: IanaTimeZone = "Australia/Lord_Howe" as IanaTimeZone;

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
    // validator layer too. Fixing `tryFromIso` itself repairs both
    // code paths in one place. This block pins the contract.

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
            expect(result.value.zone).toBe(LONDON);
        }
    });

    test("accepts ISO 8601 with offset and no bracket suffix (defaults to UTC)", () =>
    {
        const result = ZonedDateTime.tryFromIso("2024-01-01T12:00:00+00:00");

        expect(result.isOk()).toBe(true);
        if (result.isOk())
        {
            expect(result.value.zone).toBe(UTC);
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
        expect(zoned.zone).toBe(LONDON);
    });
});

describe("ZonedDateTime.of — DST disambiguation across non-standard DST sizes", () =>
{
    // Regression: the previous overlap/gap detection hardcoded a
    // 1-hour DST delta. Zones with 30-minute DST shifts
    // (`Australia/Lord_Howe`, `Australia/Norfolk`) silently
    // misclassified every ambiguous time and skipped the `'reject'`
    // policy entirely — a probe one full hour later exited the
    // 30-minute overlap window, so the algorithm believed it was
    // unambiguous. The fix derives the actual offset delta from
    // bidirectional probes around the candidate, so any plausible
    // DST size works correctly.

    describe("Australia/Lord_Howe — 30-minute fall-back overlap (2024-04-07)", () =>
    {
        // On 7 April 2024 at 02:00 LH, clocks roll back to 01:30 LH.
        // Wall-clock 01:45 occurs twice:
        //   - First instance at +11:00 offset (pre-rollback)
        //   - Second instance at +10:30 offset (post-rollback)
        const fields = [2024, 4, 7, 1, 45, 0, 0] as const;
        const zone = LORD_HOWE;

        test("'earlier' returns the first instance (+11:00 offset)", () =>
        {
            const result = ZonedDateTime.of(...fields, zone, { disambiguation: "earlier" });

            expect(result.offset.total("minutes")).toBe(11 * 60);
        });

        test("'compatible' returns the first instance (+11:00 offset)", () =>
        {
            const result = ZonedDateTime.of(...fields, zone, { disambiguation: "compatible" });

            expect(result.offset.total("minutes")).toBe(11 * 60);
        });

        test("'later' returns the second instance (+10:30 offset)", () =>
        {
            const result = ZonedDateTime.of(...fields, zone, { disambiguation: "later" });

            expect(result.offset.total("minutes")).toBe(10 * 60 + 30);
        });

        test("'reject' throws AmbiguousLocalTimeError — proving the 30-min overlap is detected", () =>
        {
            // This is the canary case: with the old 1-hour probe,
            // the algorithm missed the overlap and silently fell
            // through to "unambiguous", swallowing the reject policy.
            expect(() => ZonedDateTime.of(...fields, zone, { disambiguation: "reject" })).toThrow();
        });

        test("the two instances are exactly 30 minutes apart in real time", () =>
        {
            const earlier = ZonedDateTime.of(...fields, zone, { disambiguation: "earlier" });
            const later = ZonedDateTime.of(...fields, zone, { disambiguation: "later" });

            const deltaMs = later.instant.toEpochMilliseconds() - earlier.instant.toEpochMilliseconds();

            expect(deltaMs).toBe(30 * 60 * 1000);
        });
    });

    describe("Australia/Lord_Howe — 30-minute spring-forward gap (2024-10-06)", () =>
    {
        // On 6 October 2024 at 02:00 LH, clocks jump forward to
        // 02:30 LH. Wall-clock 02:15 doesn't exist.
        const fields = [2024, 10, 6, 2, 15, 0, 0] as const;
        const zone = LORD_HOWE;

        test("'compatible' promotes forward by 30 minutes → 02:45", () =>
        {
            const result = ZonedDateTime.of(...fields, zone, { disambiguation: "compatible" });

            expect(result.hour).toBe(2);
            expect(result.minute).toBe(45);
            expect(result.offset.total("minutes")).toBe(11 * 60);
        });

        test("'earlier' steps back by 30 minutes (not 1 hour) → 01:45 at +10:30", () =>
        {
            // With the old hardcoded 1-hour step-back, this would
            // have returned 01:45 at +11:00 — which is a fictional
            // wall-clock time in this zone on this date.
            const result = ZonedDateTime.of(...fields, zone, { disambiguation: "earlier" });

            expect(result.hour).toBe(1);
            expect(result.minute).toBe(45);
            expect(result.offset.total("minutes")).toBe(10 * 60 + 30);
        });

        test("'reject' throws SkippedLocalTimeError", () =>
        {
            expect(() => ZonedDateTime.of(...fields, zone, { disambiguation: "reject" })).toThrow();
        });
    });

    describe("Europe/London — standard 1-hour DST still works (regression guard)", () =>
    {
        // On 27 October 2024 at 02:00 BST, clocks roll back to 01:00
        // GMT. Wall-clock 01:30 occurs twice — first at +01:00 BST,
        // then at Z GMT.
        const overlapFields = [2024, 10, 27, 1, 30, 0, 0] as const;
        // On 31 March 2024 at 01:00 GMT, clocks jump forward to
        // 02:00 BST. Wall-clock 01:30 doesn't exist.
        const gapFields = [2024, 3, 31, 1, 30, 0, 0] as const;
        const zone = LONDON;

        test("overlap 'earlier' → +01:00 BST (first instance)", () =>
        {
            const result = ZonedDateTime.of(...overlapFields, zone, { disambiguation: "earlier" });

            expect(result.offset.total("minutes")).toBe(60);
        });

        test("overlap 'later' → Z GMT (second instance)", () =>
        {
            const result = ZonedDateTime.of(...overlapFields, zone, { disambiguation: "later" });

            expect(result.offset.total("minutes")).toBe(0);
        });

        test("the two London overlap instances are exactly 1 hour apart", () =>
        {
            const earlier = ZonedDateTime.of(...overlapFields, zone, { disambiguation: "earlier" });
            const later = ZonedDateTime.of(...overlapFields, zone, { disambiguation: "later" });

            const deltaMs = later.instant.toEpochMilliseconds() - earlier.instant.toEpochMilliseconds();

            expect(deltaMs).toBe(60 * 60 * 1000);
        });

        test("gap 'earlier' steps back by 1 hour → 00:30 GMT", () =>
        {
            const result = ZonedDateTime.of(...gapFields, zone, { disambiguation: "earlier" });

            expect(result.hour).toBe(0);
            expect(result.minute).toBe(30);
            expect(result.offset.total("minutes")).toBe(0);
        });
    });

    describe("Unambiguous times — never falsely detected as overlap", () =>
    {
        test("midday in summer (London BST, no DST nearby)", () =>
        {
            const result = ZonedDateTime.of(2024, 6, 15, 12, 0, 0, 0, LONDON, { disambiguation: "reject" });

            // If overlap detection were incorrectly triggered on
            // unambiguous inputs, this would throw — guard against
            // false positives in the bidirectional probe.
            expect(result.hour).toBe(12);
            expect(result.offset.total("minutes")).toBe(60);
        });

        test("midnight in winter (London GMT, no DST nearby)", () =>
        {
            const result = ZonedDateTime.of(2024, 1, 15, 0, 0, 0, 0, LONDON, { disambiguation: "reject" });

            expect(result.hour).toBe(0);
            expect(result.offset.total("minutes")).toBe(0);
        });
    });
});

describe("ZonedDateTime.assertValidZone — boot-time zone validation", () =>
{
    // Regression: callers used to validate zones by either casting
    // `as IanaTimeZone` (no runtime check) or constructing a throwaway
    // `Instant.atZone(zone)` purely for the side effect. The first
    // option deferred misconfiguration until the first write; the
    // second worked but was a confusing-looking idiom. The public
    // `assertValidZone` API replaces both with a single intention-
    // revealing call that narrows the type via `asserts`.
    //
    // The Logging module's `timestampZone` validator (see
    // LoggerConfigurator.resolveTimestampZone) is the first
    // production caller — its tests exercise the boot-time integration.
    // The cases here pin the public contract.

    test("accepts a well-known IANA zone — no throw, no return value", () =>
    {
        expect(() => ZonedDateTime.assertValidZone("Europe/London")).not.toThrow();
        expect(() => ZonedDateTime.assertValidZone("America/New_York")).not.toThrow();
        expect(() => ZonedDateTime.assertValidZone("UTC")).not.toThrow();
        expect(() => ZonedDateTime.assertValidZone("Australia/Lord_Howe")).not.toThrow();
    });

    test("rejects a typo in the region prefix — must be a fatal-style throw, not a silent miss", () =>
    {
        expect(() => ZonedDateTime.assertValidZone("Europ/London")).toThrow(InvalidZoneError);
    });

    test("rejects a typo in the city suffix", () =>
    {
        expect(() => ZonedDateTime.assertValidZone("Europe/Londn")).toThrow(InvalidZoneError);
    });

    test("rejects a completely fabricated zone", () =>
    {
        expect(() => ZonedDateTime.assertValidZone("Bogus/Zone")).toThrow(InvalidZoneError);
    });

    test("rejects the empty string explicitly — never silently treated as a default", () =>
    {
        expect(() => ZonedDateTime.assertValidZone("")).toThrow(InvalidZoneError);
    });

    test("the thrown error message names the offending zone so callers can echo it in diagnostics", () =>
    {
        try
        {
            ZonedDateTime.assertValidZone("Made/Up");
            throw new Error("Expected InvalidZoneError to be thrown");
        }
        catch (error)
        {
            expect(error).toBeInstanceOf(InvalidZoneError);
            expect((error as InvalidZoneError).message).toContain("Made/Up");
            expect((error as InvalidZoneError).zone).toBe("Made/Up");
        }
    });
});

describe("ZonedDateTime.assertValidZone — canonical IANA case-sensitivity", () =>
{
    // Regression: `Intl.DateTimeFormat` is permissive about case —
    // `'europe/london'` resolves successfully, returning canonical
    // `'Europe/London'` from `resolvedOptions().timeZone`. Luxon's
    // `setZone(...).isValid` *also* accepts the lowercase form
    // (echoing it back as the resolved name), so a validator built
    // on Luxon alone would let `'europe/london'` through.
    //
    // That permissiveness is hostile to downstream code: a value
    // passed as `'europe/london'` would compare unequal to the
    // canonical `'Europe/London'` in any string equality check, and
    // the `IanaTimeZone` brand would be carrying a value that
    // claims canonical-IANA membership but isn't. The framework
    // closes the gap by comparing the input against
    // `Intl.DateTimeFormat(...).resolvedOptions().timeZone` — the
    // platform's canonical resolution — and rejecting any mismatch.

    test("rejects lowercase form even though the underlying engine recognises it", () =>
    {
        // The canonical 'Europe/London' is accepted; the lowercase
        // form is not. This is the case the older Luxon-only check
        // missed.
        expect(() => ZonedDateTime.assertValidZone("europe/london")).toThrow(InvalidZoneError);
    });

    test("rejects all-uppercase form too — only the canonical capitalisation is valid", () =>
    {
        expect(() => ZonedDateTime.assertValidZone("EUROPE/LONDON")).toThrow(InvalidZoneError);
    });

    test("rejects partially-wrong-case form (only first segment correct)", () =>
    {
        expect(() => ZonedDateTime.assertValidZone("Europe/london")).toThrow(InvalidZoneError);
    });

    test("rejects partially-wrong-case form (only second segment correct)", () =>
    {
        expect(() => ZonedDateTime.assertValidZone("europe/London")).toThrow(InvalidZoneError);
    });

    test("rejects lowercase 'utc' — the canonical form is uppercase", () =>
    {
        expect(() => ZonedDateTime.assertValidZone("utc")).toThrow(InvalidZoneError);
    });

    test("the error names the canonical suggestion so the developer can copy-paste the fix", () =>
    {
        try
        {
            ZonedDateTime.assertValidZone("europe/london");
            throw new Error("Expected InvalidZoneError to be thrown");
        }
        catch (error)
        {
            expect(error).toBeInstanceOf(InvalidZoneError);
            const invalidZone = error as InvalidZoneError;
            expect(invalidZone.canonicalSuggestion).toBe("Europe/London");
            expect(invalidZone.message).toContain("Europe/London");
            expect(invalidZone.message).toContain("Did you mean");
        }
    });

    test("`canonicalSuggestion` is null when no canonical form exists (truly unknown zone)", () =>
    {
        // A bogus zone has no canonical resolution — `Intl` throws
        // outright. The error must surface a clean "not recognised"
        // message rather than a confusing "did you mean undefined?"
        try
        {
            ZonedDateTime.assertValidZone("Bogus/Zone");
            throw new Error("Expected InvalidZoneError to be thrown");
        }
        catch (error)
        {
            expect(error).toBeInstanceOf(InvalidZoneError);
            const invalidZone = error as InvalidZoneError;
            expect(invalidZone.canonicalSuggestion).toBeNull();
            expect(invalidZone.message).toContain("not a recognised IANA time zone");
            expect(invalidZone.message).not.toContain("Did you mean");
        }
    });
});

describe("ZonedDateTime.tryFromIso — offset range validation", () =>
{
    // Regression: `IsoPatterns.zonedDateTime` shared the same loose
    // offset pattern (`[+-]\d{2}:\d{2}`) as `IsoPatterns.instant` and
    // therefore inherited the same bug — `+25:00` and other
    // out-of-range offsets passed the shape check, were parsed by
    // the offset extractor, then silently dropped to `0` when the
    // bracket-less input pinned the result to zone `UTC`.
    //
    // The shape patterns for `instant` and `zonedDateTime` are
    // *structurally identical* in the offset portion, so a future
    // refactor of either could re-open the gap on the other without
    // tests on both sides. This block guards `zonedDateTime`
    // specifically; `Instant.test.ts` carries the matching block
    // for the bare-instant path.

    test("accepts '+14:00' (real-world max IANA offset)", () =>
    {
        const result = ZonedDateTime.tryFromIso("2024-05-09T10:00:00+14:00");

        expect(result.isOk()).toBe(true);
    });

    test("accepts '+23:59' (upper bound)", () =>
    {
        const result = ZonedDateTime.tryFromIso("2024-05-09T10:00:00+23:59");

        expect(result.isOk()).toBe(true);
    });

    test("rejects '+24:00' (above the cap)", () =>
    {
        const result = ZonedDateTime.tryFromIso("2024-05-09T10:00:00+24:00");

        expect(result.isError()).toBe(true);
    });

    test("rejects '+25:00' (out-of-range hour silently dropped under old regex)", () =>
    {
        const result = ZonedDateTime.tryFromIso("2024-05-09T10:00:00+25:00");

        expect(result.isError()).toBe(true);
    });

    test("rejects '+14:60' (minute out of range)", () =>
    {
        const result = ZonedDateTime.tryFromIso("2024-05-09T10:00:00+14:60");

        expect(result.isError()).toBe(true);
    });

    test("rejects '+25:00[Europe/London]' — bogus offset rejected even when a valid bracket zone is present", () =>
    {
        // The bracket-zone suffix is a separate concern; the offset
        // gate must run regardless. A previous worry was that the
        // bracket would somehow "rescue" the bogus offset because
        // the bracket zone takes precedence in `fromInstant`. The
        // regex closes that escape hatch — the input never even
        // parses.
        const result = ZonedDateTime.tryFromIso("2024-05-09T10:00:00+25:00[Europe/London]");

        expect(result.isError()).toBe(true);
    });

    test("offset still drives the computed instant correctly after the tightening", () =>
    {
        // Regression guard for the fix itself: the tightening must
        // not have accidentally truncated or zeroed any in-range
        // offset. 10:00 +05:30 should equal 04:30 UTC, not 10:00 UTC.
        const zoned = ZonedDateTime.fromIso("2024-05-09T10:00:00+05:30");
        const utcEquivalent = Instant.fromIso("2024-05-09T04:30:00Z");

        expect(zoned.instant.toEpochMilliseconds()).toBe(utcEquivalent.toEpochMilliseconds());
    });
});
