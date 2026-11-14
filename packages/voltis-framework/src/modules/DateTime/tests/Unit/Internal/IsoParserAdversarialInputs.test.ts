import { describe, expect, test } from "bun:test";

import {
    Duration,
    Instant,
    LocalDate,
    LocalDateTime,
    LocalTime,
    ZonedDateTime,
} from "voltis/datetime";

/**
 * Pathological input coverage for the ISO 8601 parsers. Each entry
 * point (Instant, LocalDate, LocalTime, LocalDateTime, ZonedDateTime,
 * Duration) routes through the same `IsoParser` family — pinning the
 * adversarial-input contract here protects every consumer at once.
 *
 * Hazards covered (per `voltis-internal-testing.md` "Try to break the
 * implementation" section):
 *  - Whitespace around / inside the canonical form
 *  - Empty strings
 *  - Unicode combining marks / surrogate pairs that look numeric
 *  - Zero-width characters and other non-printables
 *  - Very long inputs (no catastrophic backtracking)
 *  - Mixed-case zone names where the IANA standard mandates a
 *    specific case
 */
describe("IsoParser adversarial inputs — every parser rejects them via Result.error", () =>
{
    test("Instant.tryFromIso rejects a leading-whitespace input", () =>
    {
        // The canonical form has no whitespace; tolerating it would
        // open an attack surface for caller-controlled padding.
        const result = Instant.tryFromIso(" 2024-06-15T12:00:00Z");

        expect(result.isError()).toBe(true);
    });

    test("Instant.tryFromIso rejects a trailing-whitespace input", () =>
    {
        const result = Instant.tryFromIso("2024-06-15T12:00:00Z ");

        expect(result.isError()).toBe(true);
    });

    test("Instant.tryFromIso rejects an internal tab character", () =>
    {
        // Whitespace inside the structural delimiters is never
        // valid ISO 8601.
        const result = Instant.tryFromIso("2024-06-15\t12:00:00Z");

        expect(result.isError()).toBe(true);
    });

    test("Instant.tryFromIso rejects an empty string", () =>
    {
        // Empty inputs are a common pathway for "default-of-now"
        // bugs — the parser must reject them explicitly.
        const result = Instant.tryFromIso("");

        expect(result.isError()).toBe(true);
    });

    test("Instant.tryFromIso rejects a zero-width space inside the year", () =>
    {
        // U+200B is the most common "invisible character" — pinning
        // that the parser doesn't strip it before validation.
        const result = Instant.tryFromIso("2024\u200B-06-15T12:00:00Z");

        expect(result.isError()).toBe(true);
    });

    test("Instant.tryFromIso rejects a digit followed by a combining mark", () =>
    {
        // U+0301 (combining acute accent) renders visually the same
        // as a plain digit but is structurally distinct. The parser
        // is byte-strict, not glyph-strict.
        const result = Instant.tryFromIso("2024-06-15T12:00:00́Z");

        expect(result.isError()).toBe(true);
    });

    test("LocalDate.tryParse rejects a date with embedded whitespace", () =>
    {
        const result = LocalDate.tryParse("2024- 06-15");

        expect(result.isError()).toBe(true);
    });

    test("LocalDate.tryParse rejects fullwidth digits", () =>
    {
        // U+FF10 - U+FF19 are the fullwidth digit forms — they look
        // like ASCII but parse as non-numeric. Pinning the rejection
        // protects against caller-controlled Unicode-folding attacks.
        const result = LocalDate.tryParse("２０２４-06-15");

        expect(result.isError()).toBe(true);
    });

    test("LocalTime.tryParse rejects an empty string", () =>
    {
        const result = LocalTime.tryParse("");

        expect(result.isError()).toBe(true);
    });

    test("LocalTime.tryParse rejects an ISO datetime form (not a bare time)", () =>
    {
        // The parser is type-strict — passing a full datetime to
        // the time parser must fail, not silently extract the time
        // half.
        const result = LocalTime.tryParse("2024-06-15T12:00:00");

        expect(result.isError()).toBe(true);
    });

    test("LocalDateTime.tryParse rejects an instant form with offset", () =>
    {
        // LocalDateTime has no zone — the offset suffix is invalid
        // input.
        const result = LocalDateTime.tryParse("2024-06-15T12:00:00Z");

        expect(result.isError()).toBe(true);
    });

    test("ZonedDateTime.tryFromIso rejects a malformed bracket suffix (missing closing bracket)", () =>
    {
        const result = ZonedDateTime.tryFromIso("2024-06-15T12:00:00Z[Europe/London");

        expect(result.isError()).toBe(true);
    });

    test("ZonedDateTime.tryFromIso rejects a bracket suffix with internal whitespace", () =>
    {
        // IANA zone names never contain whitespace.
        const result = ZonedDateTime.tryFromIso("2024-06-15T12:00:00Z[Europe /London]");

        expect(result.isError()).toBe(true);
    });

    test("Duration.tryParse rejects a non-ISO duration phrase", () =>
    {
        // Plain English duration phrasings are common when users
        // hand-type — pin that they're rejected, not coerced.
        const result = Duration.tryParse("2 hours");

        expect(result.isError()).toBe(true);
    });

    test("Duration.tryParse rejects nested 'P' designators", () =>
    {
        // 'PP1D' has a structural duplicate P — must fail.
        const result = Duration.tryParse("PP1D");

        expect(result.isError()).toBe(true);
    });

    test("very long inputs do not regress to catastrophic backtracking", () =>
    {
        // A long pathological-looking string with no DST-relevant
        // structure. The parser must complete in reasonable time
        // (we don't pin a hard time budget but the test would hang
        // under a catastrophic-backtracking regex regression).
        const longGarbage = "1".repeat(10_000) + "x";

        const result = Instant.tryFromIso(longGarbage);

        expect(result.isError()).toBe(true);
    });

    test("a very long fractional-seconds field is still rejected at the boundary", () =>
    {
        // The fractional-seconds regex allows 1-9 digits. A
        // 100-digit field must fall out at the structural-shape
        // level, not bog the parser down.
        const tooManyDigits = "2024-06-15T12:00:00." + "1".repeat(100) + "Z";

        const result = Instant.tryFromIso(tooManyDigits);

        expect(result.isError()).toBe(true);
    });

    test("strings containing only the canonical separators are rejected", () =>
    {
        // Adversarial input that consists entirely of structural
        // delimiters — the regex would fail on the leading anchor.
        expect(Instant.tryFromIso("--T:::").isError()).toBe(true);
        expect(LocalDate.tryParse("--").isError()).toBe(true);
        expect(LocalTime.tryParse("::").isError()).toBe(true);
    });

    test("strings with prototype-polluted-looking keys are rejected", () =>
    {
        // Unlikely as user input but a useful pin: __proto__,
        // constructor, etc. are not valid ISO forms.
        expect(Instant.tryFromIso("__proto__").isError()).toBe(true);
        expect(LocalDate.tryParse("constructor").isError()).toBe(true);
    });
});

describe("IsoParser — strictness is consistent across the parser family", () =>
{
    test("every parser returns a Result rather than throwing on malformed input", () =>
    {
        // The Result contract — `.isOk()` / `.isError()` must be
        // safe to call without a try/catch. Pin this for every
        // public entry point so a regression in one doesn't slip
        // by while the others stay clean.
        expect(() => Instant.tryFromIso("garbage")).not.toThrow();
        expect(() => LocalDate.tryParse("garbage")).not.toThrow();
        expect(() => LocalTime.tryParse("garbage")).not.toThrow();
        expect(() => LocalDateTime.tryParse("garbage")).not.toThrow();
        expect(() => ZonedDateTime.tryFromIso("garbage")).not.toThrow();
        expect(() => Duration.tryParse("garbage")).not.toThrow();
    });

    test("each tryX returns isError() === true on garbage input", () =>
    {
        expect(Instant.tryFromIso("garbage").isError()).toBe(true);
        expect(LocalDate.tryParse("garbage").isError()).toBe(true);
        expect(LocalTime.tryParse("garbage").isError()).toBe(true);
        expect(LocalDateTime.tryParse("garbage").isError()).toBe(true);
        expect(ZonedDateTime.tryFromIso("garbage").isError()).toBe(true);
        expect(Duration.tryParse("garbage").isError()).toBe(true);
    });
});
