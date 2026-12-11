import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { Duration, type IanaTimeZone, Instant, LocalDate, LocalDateTime, LocalTime, ZonedDateTime } from "voltis/datetime";
import { InvalidFormatError } from "#voltis/modules/DateTime/Errors/InvalidFormatError";
import {
    clearGlobalConfigState,
    installTestConfigRepository,
} from "#voltis/modules/Testing/Internal/Config/ConfigTestHelpers";
import { v } from "#voltis/modules/Validation/Helpers/v";

const UTC: IanaTimeZone = "UTC" as IanaTimeZone;
const LONDON: IanaTimeZone = "Europe/London" as IanaTimeZone;
const NEW_YORK: IanaTimeZone = "America/New_York" as IanaTimeZone;

describe("DateTime field validators", () =>
{
    describe("v.localDate() — input coercion", () =>
    {
        test("ISO 8601 calendar dates are parsed into LocalDate instances on the validated payload", async () =>
        {
            const schema = v.schema({ when: v.localDate().required() });

            const result = await schema.validateWithoutThrow({ when: "2026-06-15" });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data.when).toBeInstanceOf(LocalDate);
                expect(result.data.when.toIso()).toBe("2026-06-15");
            }
        });

        test("a typed LocalDate instance is accepted as-is", async () =>
        {
            const schema = v.schema({ when: v.localDate().required() });
            const input = LocalDate.parse("2026-06-15");

            const result = await schema.validateWithoutThrow({ when: input });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data.when).toBe(input);
            }
        });

        test("a malformed string is rejected with the type error", async () =>
        {
            const schema = v.schema({ when: v.localDate().required() });

            const result = await schema.validateWithoutThrow({ when: "not-a-date" });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().when).toBe("The when field must be a valid calendar date.");
            }
        });

        test("non-string, non-LocalDate input is rejected", async () =>
        {
            const schema = v.schema({ when: v.localDate().required() });

            const result = await schema.validateWithoutThrow({ when: 1234567890 });

            expect(result.success).toBe(false);
        });

        test("a calendar-invalid date (Feb 30) is rejected by the strict ISO parser", async () =>
        {
            const schema = v.schema({ when: v.localDate().required() });

            const result = await schema.validateWithoutThrow({ when: "2024-02-30" });

            expect(result.success).toBe(false);
        });
    });

    describe("v.localDate() — .format(token) non-ISO parsing", () =>
    {
        // Parsing through a Voltis format token resolves the default
        // locale from `config('app.locale')` (so locale-aware tokens
        // like EEEE / MMMM are deterministic across deployment
        // environments). The unit test runner doesn't bootstrap the
        // full Application, so we install a minimal config repository
        // here. Mirrors the production setup: every Voltis app ships
        // `config/app.ts` with `locale: env('APP_LOCALE', 'en-GB')`.
        beforeAll(() =>
        {
            const repository = installTestConfigRepository();
            repository.set("app.locale", "en-GB");
        });

        afterAll(() =>
        {
            clearGlobalConfigState();
        });

        test("a format token parses date-only strings in alternative shapes", async () =>
        {
            const schema = v.schema({ when: v.localDate({ format: "dd/MM/yyyy" }).required() });

            const result = await schema.validateWithoutThrow({ when: "15/06/2026" });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data.when.toIso()).toBe("2026-06-15");
            }
        });

        test("input that doesn't match the configured format is rejected", async () =>
        {
            const schema = v.schema({ when: v.localDate({ format: "dd/MM/yyyy" }).required() });

            // The default ISO form is no longer accepted once a custom
            // format is configured — the format string is authoritative.
            const result = await schema.validateWithoutThrow({ when: "2026-06-15" });

            expect(result.success).toBe(false);
        });

        test("an unknown format token fails at construction via FormatTokens.validate", () =>
        {
            // `Q` is not a Voltis-supported token; constructing the
            // validator must throw rather than silently rejecting every
            // input at runtime.
            expect(() => v.localDate({ format: "Q-yyyy" })).toThrow(InvalidFormatError);
        });
    });

    describe("v.localTime() — input coercion (happy + error paths)", () =>
    {
        // Regression: the per-validator block below previously only had
        // a single happy-path smoke test for `v.localTime()`, so the
        // type's actual rejection contract was never exercised.
        // `v.localDate()` had full coverage and the other five datetime
        // validators did not — this block closes that gap.
        //
        // This block matches the depth of the `v.localDate()` coverage
        // above: valid input round-trips, typed instance pass-through,
        // and a deliberate spread of error inputs that probe the
        // type-domain hazards of `LocalTime` (out-of-range fields,
        // wrong-type strings, non-string values).

        test("a valid HH:mm:ss string is parsed into a LocalTime instance", async () =>
        {
            const schema = v.schema({ when: v.localTime().required() });

            const result = await schema.validateWithoutThrow({ when: "10:30:00" });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data.when).toBeInstanceOf(LocalTime);
                expect(result.data.when.hour).toBe(10);
                expect(result.data.when.minute).toBe(30);
                expect(result.data.when.second).toBe(0);
            }
        });

        test("a typed LocalTime instance is accepted as-is", async () =>
        {
            const schema = v.schema({ when: v.localTime().required() });
            const input = LocalTime.of(10, 30, 0);

            const result = await schema.validateWithoutThrow({ when: input });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data.when).toBe(input);
            }
        });

        test("the empty string is rejected with the type error", async () =>
        {
            const schema = v.schema({ when: v.localTime().required() });

            const result = await schema.validateWithoutThrow({ when: "" });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().when).toBe("The when field must be a valid time of day.");
            }
        });

        test("out-of-range hour 25:00:00 is rejected", async () =>
        {
            // A previous version of `LocalTime.tryParse` silently
            // accepted hour 25 because the regex permitted any two
            // digits before the colon. This test pins the current
            // strict behaviour.
            const schema = v.schema({ when: v.localTime().required() });

            const result = await schema.validateWithoutThrow({ when: "25:00:00" });

            expect(result.success).toBe(false);
        });

        test("out-of-range hour 24:00:00 is rejected (no 24:00 convention)", async () =>
        {
            // Some libraries treat 24:00:00 as midnight-end-of-day —
            // Voltis does not, since `LocalTime` is a strict time-of-day
            // type with no day-roll-over semantics. The boundary is
            // 23:59:59.999.
            const schema = v.schema({ when: v.localTime().required() });

            const result = await schema.validateWithoutThrow({ when: "24:00:00" });

            expect(result.success).toBe(false);
        });

        test("out-of-range minute 10:60:00 is rejected", async () =>
        {
            const schema = v.schema({ when: v.localTime().required() });

            const result = await schema.validateWithoutThrow({ when: "10:60:00" });

            expect(result.success).toBe(false);
        });

        test("out-of-range second 10:00:60 is rejected (no leap-second support)", async () =>
        {
            const schema = v.schema({ when: v.localTime().required() });

            const result = await schema.validateWithoutThrow({ when: "10:00:60" });

            expect(result.success).toBe(false);
        });

        test("a string with a Z suffix is rejected — that names an Instant, not a LocalTime", async () =>
        {
            // `10:00:00Z` is a UTC moment-of-day (effectively part of
            // an Instant), not a zoneless wall-clock time. Letting
            // the Z slip through would mean the validator was
            // semantically blurring two different types.
            const schema = v.schema({ when: v.localTime().required() });

            const result = await schema.validateWithoutThrow({ when: "10:00:00Z" });

            expect(result.success).toBe(false);
        });

        test("a string with a date prefix is rejected — that names a LocalDateTime", async () =>
        {
            const schema = v.schema({ when: v.localTime().required() });

            const result = await schema.validateWithoutThrow({ when: "2026-06-15 10:00:00" });

            expect(result.success).toBe(false);
        });

        test("a number is rejected (no seconds-since-midnight coercion)", async () =>
        {
            const schema = v.schema({ when: v.localTime().required() });

            const result = await schema.validateWithoutThrow({ when: 36000 });

            expect(result.success).toBe(false);
        });
    });

    describe("v.localDateTime() — input coercion (happy + error paths)", () =>
    {
        // `v.localDateTime()` accepting `'2026-06-15T10:00:00Z'` would
        // be a category mistake — the type is *local*, meaning no zone
        // or offset information. The validator must reject any string
        // that carries one.

        test("a valid local ISO string is parsed into a LocalDateTime instance", async () =>
        {
            const schema = v.schema({ when: v.localDateTime().required() });

            const result = await schema.validateWithoutThrow({ when: "2026-06-15T10:00:00" });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data.when).toBeInstanceOf(LocalDateTime);
                expect(result.data.when.year).toBe(2026);
                expect(result.data.when.month).toBe(6);
                expect(result.data.when.day).toBe(15);
            }
        });

        test("a typed LocalDateTime instance is accepted as-is", async () =>
        {
            const schema = v.schema({ when: v.localDateTime().required() });
            const input = LocalDateTime.of(2026, 6, 15, 10, 0, 0);

            const result = await schema.validateWithoutThrow({ when: input });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data.when).toBe(input);
            }
        });

        test("a string carrying a UTC Z marker is rejected", async () =>
        {
            // `2026-06-15T10:00:00Z` names a moment on the global
            // timeline (an Instant), not a local wall-clock value.
            // Letting it through would silently strip the zone
            // information and re-interpret it as a local time —
            // a classic category-mistake bug.
            const schema = v.schema({ when: v.localDateTime().required() });

            const result = await schema.validateWithoutThrow({ when: "2026-06-15T10:00:00Z" });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().when).toBe("The when field must be a valid local datetime.");
            }
        });

        test("a string carrying a +HH:MM offset is rejected (same reason as Z)", async () =>
        {
            const schema = v.schema({ when: v.localDateTime().required() });

            const result = await schema.validateWithoutThrow({ when: "2026-06-15T10:00:00+01:00" });

            expect(result.success).toBe(false);
        });

        test("a calendar-invalid date (Feb 30) is rejected by the strict parser", async () =>
        {
            const schema = v.schema({ when: v.localDateTime().required() });

            const result = await schema.validateWithoutThrow({ when: "2026-02-30T10:00:00" });

            expect(result.success).toBe(false);
        });

        test("month 13 is rejected", async () =>
        {
            const schema = v.schema({ when: v.localDateTime().required() });

            const result = await schema.validateWithoutThrow({ when: "2026-13-01T10:00:00" });

            expect(result.success).toBe(false);
        });

        test("a date-only string is rejected — that names a LocalDate", async () =>
        {
            const schema = v.schema({ when: v.localDateTime().required() });

            const result = await schema.validateWithoutThrow({ when: "2026-06-15" });

            expect(result.success).toBe(false);
        });

        test("a time-only string is rejected — that names a LocalTime", async () =>
        {
            const schema = v.schema({ when: v.localDateTime().required() });

            const result = await schema.validateWithoutThrow({ when: "10:00:00" });

            expect(result.success).toBe(false);
        });

        test("a slash-separator date (`yyyy/MM/dd`) is rejected by the strict ISO parser", async () =>
        {
            const schema = v.schema({ when: v.localDateTime().required() });

            const result = await schema.validateWithoutThrow({ when: "2026/06/15T10:00:00" });

            expect(result.success).toBe(false);
        });

        test("the empty string is rejected", async () =>
        {
            const schema = v.schema({ when: v.localDateTime().required() });

            const result = await schema.validateWithoutThrow({ when: "" });

            expect(result.success).toBe(false);
        });

        test("a number is rejected", async () =>
        {
            const schema = v.schema({ when: v.localDateTime().required() });

            const result = await schema.validateWithoutThrow({ when: 1717846800000 });

            expect(result.success).toBe(false);
        });
    });

    describe("v.localDateTime() — { format } opens up slash-separated and other non-ISO shapes", () =>
    {
        // The default `v.localDateTime()` parser is strict ISO 8601, so
        // human-friendly forms like `2026/06/15 10:00:00` are rejected
        // (pinned in the input-coercion block above). That's deliberate
        // — ISO 8601 is the canonical machine-readable shape and the
        // default refuses anything outside it.
        //
        // Callers that genuinely need a slash-separated or otherwise
        // locale-conventional input opt in via the `{ format }` token
        // option. This block makes the contract visible side-by-side
        // with the rejection: the strict default and the opt-in
        // format-aware variant are part of the same intentional design.
        //
        // Mirrors the existing `v.localDate() — .format(token) non-ISO
        // parsing` block above; both establish the same pattern across
        // the validator family.

        beforeAll(() =>
        {
            // Same setup rationale as the `v.localDate() — .format(token)`
            // block: `parseWithFormat` reads `config('app.locale')` so
            // locale-aware tokens (EEEE, MMMM) are deterministic.
            const repository = installTestConfigRepository();
            repository.set("app.locale", "en-GB");
        });

        afterAll(() =>
        {
            clearGlobalConfigState();
        });

        test("`yyyy/MM/dd HH:mm:ss` accepts the slash-separated form that the default parser rejects", async () =>
        {
            // Side-by-side proof: the same input that fails the default
            // strict-ISO parser succeeds when the caller declares the
            // shape explicitly. No silent coercion — opt-in only.
            const schema = v.schema({
                when: v.localDateTime({ format: "yyyy/MM/dd HH:mm:ss" }).required(),
            });

            const result = await schema.validateWithoutThrow({ when: "2026/06/15 10:00:00" });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data.when).toBeInstanceOf(LocalDateTime);
                expect(result.data.when.year).toBe(2026);
                expect(result.data.when.month).toBe(6);
                expect(result.data.when.day).toBe(15);
                expect(result.data.when.hour).toBe(10);
            }
        });

        test("the canonical ISO form is no longer accepted once a custom format is configured", async () =>
        {
            // Mirrors the `v.localDate()` companion test: declaring a
            // `format` makes it authoritative. Inputs that don't match
            // the configured shape are rejected even if they would
            // have parsed under the default strict-ISO parser. The
            // explicit declaration is treated as the single source of
            // truth for what counts as valid.
            const schema = v.schema({
                when: v.localDateTime({ format: "yyyy/MM/dd HH:mm:ss" }).required(),
            });

            const result = await schema.validateWithoutThrow({ when: "2026-06-15T10:00:00" });

            expect(result.success).toBe(false);
        });

        test("a UK-style `dd/MM/yyyy HH:mm:ss` format accepts the matching locale shape", async () =>
        {
            // A second worked example so the test acts as documentation
            // — the format option isn't limited to one rearrangement
            // of the ISO order. Any Voltis format-token string is
            // valid as long as `FormatTokens.validate` accepts it.
            const schema = v.schema({
                when: v.localDateTime({ format: "dd/MM/yyyy HH:mm:ss" }).required(),
            });

            const result = await schema.validateWithoutThrow({ when: "15/06/2026 10:00:00" });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data.when.day).toBe(15);
                expect(result.data.when.month).toBe(6);
                expect(result.data.when.year).toBe(2026);
            }
        });
    });

    describe("v.zonedDateTime() — input coercion (happy + error paths)", () =>
    {
        // The `{ format, requireZoneSuffix }` interaction is covered
        // exhaustively further down. This block targets the *base*
        // coercion contract — the rejection paths that exist without
        // any options at all.

        test("a valid ISO string with offset is parsed into a ZonedDateTime", async () =>
        {
            const schema = v.schema({ when: v.zonedDateTime().required() });

            const result = await schema.validateWithoutThrow({ when: "2026-06-15T10:00:00+01:00" });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data.when).toBeInstanceOf(ZonedDateTime);
            }
        });

        test("a typed ZonedDateTime instance is accepted as-is", async () =>
        {
            const schema = v.schema({ when: v.zonedDateTime().required() });
            const input = ZonedDateTime.fromIso("2026-06-15T10:00:00+01:00[Europe/London]");

            const result = await schema.validateWithoutThrow({ when: input });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data.when).toBe(input);
            }
        });

        test("an ISO string with neither offset nor bracket is rejected — that names a LocalDateTime", async () =>
        {
            // The whole point of `ZonedDateTime` is that it carries
            // zone identity. A string without offset and without
            // bracket has neither — it's a local wall-clock value
            // dressed up to look zoned, and accepting it would lose
            // information silently.
            const schema = v.schema({ when: v.zonedDateTime().required() });

            const result = await schema.validateWithoutThrow({ when: "2026-06-15T10:00:00" });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().when).toBe("The when field must be a valid zoned datetime.");
            }
        });

        test("a bracket naming an unknown IANA zone is rejected", async () =>
        {
            // The bracket shape is satisfied (`[Not/Real]` matches
            // the suffix regex), but the zone name itself isn't a
            // recognised IANA entry. The earlier fix taught
            // `ZonedDateTime.tryFromIso` to reject this rather than
            // throwing uncaught (the old behaviour); this test pins
            // that contract end-to-end through the validator.
            const schema = v.schema({ when: v.zonedDateTime().required() });

            const result = await schema.validateWithoutThrow({
                when: "2026-06-15T10:00:00+00:00[Not/Real]",
            });

            expect(result.success).toBe(false);
        });

        test("a calendar-invalid date (Feb 30) is rejected", async () =>
        {
            const schema = v.schema({ when: v.zonedDateTime().required() });

            const result = await schema.validateWithoutThrow({ when: "2026-02-30T10:00:00+01:00" });

            expect(result.success).toBe(false);
        });

        test("the empty string is rejected", async () =>
        {
            const schema = v.schema({ when: v.zonedDateTime().required() });

            const result = await schema.validateWithoutThrow({ when: "" });

            expect(result.success).toBe(false);
        });

        test("a plain object is rejected (no shape-coercion)", async () =>
        {
            const schema = v.schema({ when: v.zonedDateTime().required() });

            const result = await schema.validateWithoutThrow({ when: { hour: 10 } });

            expect(result.success).toBe(false);
        });

        test("a number is rejected", async () =>
        {
            const schema = v.schema({ when: v.zonedDateTime().required() });

            const result = await schema.validateWithoutThrow({ when: 1717846800000 });

            expect(result.success).toBe(false);
        });
    });

    describe("v.duration() — input coercion (happy + error paths)", () =>
    {
        // Reviewer flagged `v.duration()` accepting bare `'PT'` as an
        // example of the missing error-path coverage. The current
        // parser correctly rejects it (the `T` designator must be
        // followed by at least one time component); this block pins
        // that behaviour and a wider spread of malformed durations.

        test("a valid ISO duration string is parsed into a Duration instance", async () =>
        {
            const schema = v.schema({ when: v.duration().required() });

            const result = await schema.validateWithoutThrow({ when: "PT2H30M" });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data.when).toBeInstanceOf(Duration);
            }
        });

        test("a typed Duration instance is accepted as-is", async () =>
        {
            const schema = v.schema({ when: v.duration().required() });
            const input = Duration.parse("PT2H30M");

            const result = await schema.validateWithoutThrow({ when: input });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data.when).toBe(input);
            }
        });

        test("a bare `T` designator (PT) is rejected", async () =>
        {
            // `PT` has the time-separator but no time components.
            // ISO 8601 requires at least one component to follow.
            // An older bug in `IsoPatterns.duration` let this through.
            const schema = v.schema({ when: v.duration().required() });

            const result = await schema.validateWithoutThrow({ when: "PT" });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().when).toBe("The when field must be a valid ISO 8601 duration.");
            }
        });

        test("a bare `P` designator (P) is rejected", async () =>
        {
            // Same family of bug as `PT` — the designator with no
            // components.
            const schema = v.schema({ when: v.duration().required() });

            const result = await schema.validateWithoutThrow({ when: "P" });

            expect(result.success).toBe(false);
        });

        test("a duration missing the leading `P` is rejected", async () =>
        {
            const schema = v.schema({ when: v.duration().required() });

            const result = await schema.validateWithoutThrow({ when: "1Y" });

            expect(result.success).toBe(false);
        });

        test("lowercase designators are rejected — ISO 8601 mandates uppercase", async () =>
        {
            const schema = v.schema({ when: v.duration().required() });

            const result = await schema.validateWithoutThrow({ when: "pt2h" });

            expect(result.success).toBe(false);
        });

        test("the empty string is rejected", async () =>
        {
            const schema = v.schema({ when: v.duration().required() });

            const result = await schema.validateWithoutThrow({ when: "" });

            expect(result.success).toBe(false);
        });

        test("non-duration nonsense input is rejected", async () =>
        {
            const schema = v.schema({ when: v.duration().required() });

            const result = await schema.validateWithoutThrow({ when: "garbage" });

            expect(result.success).toBe(false);
        });

        test("a number is rejected (no seconds-to-duration coercion)", async () =>
        {
            const schema = v.schema({ when: v.duration().required() });

            const result = await schema.validateWithoutThrow({ when: 9000 });

            expect(result.success).toBe(false);
        });

        test("{ allowCalendarUnits: false } rejects durations carrying years", async () =>
        {
            // Existing smoke-test variant — kept here to keep the
            // option's contract close to the per-field coverage.
            const schema = v.schema({
                when: v.duration({ allowCalendarUnits: false }).required(),
            });

            const result = await schema.validateWithoutThrow({ when: "P1Y" });

            expect(result.success).toBe(false);
        });

        test("{ allowCalendarUnits: false } rejects durations carrying months", async () =>
        {
            const schema = v.schema({
                when: v.duration({ allowCalendarUnits: false }).required(),
            });

            const result = await schema.validateWithoutThrow({ when: "P1M" });

            expect(result.success).toBe(false);
        });
    });

    describe("v.instant() — input coercion (happy + error paths)", () =>
    {
        // Reviewer flagged `v.instant()` rejecting `'2026-06-15'`
        // as a case to pin — a date-only string names a `LocalDate`,
        // not an `Instant` (which requires a time component AND zone
        // information to denote a unique moment).

        test("a valid ISO string with Z suffix is parsed into an Instant", async () =>
        {
            const schema = v.schema({ when: v.instant().required() });

            const result = await schema.validateWithoutThrow({ when: "2026-06-15T10:00:00Z" });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data.when).toBeInstanceOf(Instant);
            }
        });

        test("a valid ISO string with +HH:MM offset is parsed into an Instant", async () =>
        {
            const schema = v.schema({ when: v.instant().required() });

            const result = await schema.validateWithoutThrow({ when: "2026-06-15T10:00:00+01:00" });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data.when).toBeInstanceOf(Instant);
            }
        });

        test("a typed Instant instance is accepted as-is", async () =>
        {
            const schema = v.schema({ when: v.instant().required() });
            const input = Instant.fromIso("2026-06-15T10:00:00Z");

            const result = await schema.validateWithoutThrow({ when: input });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data.when).toBe(input);
            }
        });

        test("an ISO string without offset is rejected — Instant requires a global moment", async () =>
        {
            const schema = v.schema({ when: v.instant().required() });

            const result = await schema.validateWithoutThrow({ when: "2026-06-15T10:00:00" });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().when).toBe("The when field must be a valid ISO 8601 instant.");
            }
        });

        test("a date-only string is rejected (names a LocalDate, not an Instant)", async () =>
        {
            // `2026-06-15` names a `LocalDate`, not an `Instant`.
            // The strict ISO parser refuses the date-only shape so
            // a misuse here surfaces loudly rather than being
            // coerced to midnight-UTC.
            const schema = v.schema({ when: v.instant().required() });

            const result = await schema.validateWithoutThrow({ when: "2026-06-15" });

            expect(result.success).toBe(false);
        });

        test("a date-only string with Z suffix is rejected (no time component)", async () =>
        {
            // Edge case: `2026-06-15Z` looks zone-marked but has
            // no time — still not an Instant.
            const schema = v.schema({ when: v.instant().required() });

            const result = await schema.validateWithoutThrow({ when: "2026-06-15Z" });

            expect(result.success).toBe(false);
        });

        test("whitespace-padded input is rejected (no trim coercion at the boundary)", async () =>
        {
            // Validators don't silently trim. If a caller has
            // whitespace in their input, they need to clean it
            // first — otherwise a stray space could mask a real
            // shape mismatch.
            const schema = v.schema({ when: v.instant().required() });

            const result = await schema.validateWithoutThrow({ when: "  2026-06-15T10:00:00Z  " });

            expect(result.success).toBe(false);
        });

        test("the empty string is rejected", async () =>
        {
            const schema = v.schema({ when: v.instant().required() });

            const result = await schema.validateWithoutThrow({ when: "" });

            expect(result.success).toBe(false);
        });

        test("a number (epoch milliseconds) is rejected — no implicit coercion", async () =>
        {
            // A user that has epoch ms in hand should call
            // `Instant.fromEpochMilliseconds(...)` explicitly and
            // pass the instance. The validator deliberately
            // refuses numbers so the data shape is unambiguous
            // when reading a schema.
            const schema = v.schema({ when: v.instant().required() });

            const result = await schema.validateWithoutThrow({ when: 1717846800000 });

            expect(result.success).toBe(false);
        });

        test("a boolean is rejected", async () =>
        {
            const schema = v.schema({ when: v.instant().required() });

            const result = await schema.validateWithoutThrow({ when: true });

            expect(result.success).toBe(false);
        });

        test("an array is rejected", async () =>
        {
            const schema = v.schema({ when: v.instant().required() });

            const result = await schema.validateWithoutThrow({ when: [2026, 6, 15] });

            expect(result.success).toBe(false);
        });
    });

    describe("Comparison rules (via v.localDate())", () =>
    {
        test(".after(bound) requires strict-after (equal fails)", async () =>
        {
            const schema = v.schema({
                when: v.localDate().required().after(LocalDate.parse("2026-06-15")),
            });

            const equalResult = await schema.validateWithoutThrow({ when: "2026-06-15" });
            const afterResult = await schema.validateWithoutThrow({ when: "2026-06-16" });

            expect(equalResult.success).toBe(false);
            expect(afterResult.success).toBe(true);
        });

        test(".before(bound) requires strict-before (equal fails)", async () =>
        {
            const schema = v.schema({
                when: v.localDate().required().before(LocalDate.parse("2026-06-15")),
            });

            const equalResult = await schema.validateWithoutThrow({ when: "2026-06-15" });
            const beforeResult = await schema.validateWithoutThrow({ when: "2026-06-14" });

            expect(equalResult.success).toBe(false);
            expect(beforeResult.success).toBe(true);
        });

        test(".afterOrEqual(bound) accepts equality", async () =>
        {
            const schema = v.schema({
                when: v.localDate().required().afterOrEqual(LocalDate.parse("2026-06-15")),
            });

            const equalResult = await schema.validateWithoutThrow({ when: "2026-06-15" });
            const beforeResult = await schema.validateWithoutThrow({ when: "2026-06-14" });

            expect(equalResult.success).toBe(true);
            expect(beforeResult.success).toBe(false);
        });

        test(".beforeOrEqual(bound) accepts equality", async () =>
        {
            const schema = v.schema({
                when: v.localDate().required().beforeOrEqual(LocalDate.parse("2026-06-15")),
            });

            const equalResult = await schema.validateWithoutThrow({ when: "2026-06-15" });
            const afterResult = await schema.validateWithoutThrow({ when: "2026-06-16" });

            expect(equalResult.success).toBe(true);
            expect(afterResult.success).toBe(false);
        });

        test(".between(low, high) is inclusive at both ends by default", async () =>
        {
            const schema = v.schema({
                when: v.localDate().required().between(
                    LocalDate.parse("2026-06-10"),
                    LocalDate.parse("2026-06-20")
                ),
            });

            const lowEdge = await schema.validateWithoutThrow({ when: "2026-06-10" });
            const middle = await schema.validateWithoutThrow({ when: "2026-06-15" });
            const highEdge = await schema.validateWithoutThrow({ when: "2026-06-20" });
            const outside = await schema.validateWithoutThrow({ when: "2026-06-21" });

            expect(lowEdge.success).toBe(true);
            expect(middle.success).toBe(true);
            expect(highEdge.success).toBe(true);
            expect(outside.success).toBe(false);
        });

        test(".between(low, high, { inclusive: false }) excludes the upper bound", async () =>
        {
            const schema = v.schema({
                when: v.localDate().required().between(
                    LocalDate.parse("2026-06-10"),
                    LocalDate.parse("2026-06-20"),
                    { inclusive: false }
                ),
            });

            const highEdge = await schema.validateWithoutThrow({ when: "2026-06-20" });
            const justBelow = await schema.validateWithoutThrow({ when: "2026-06-19" });

            expect(highEdge.success).toBe(false);
            expect(justBelow.success).toBe(true);
        });
    });

    /**
     * Parallel comparison-rule coverage for every datetime field other
     * than `v.localDate()` (which is exercised exhaustively above).
     * Each field type wires the same five rules
     * (`after`/`before`/`afterOrEqual`/`beforeOrEqual`/`between`) into
     * the shared `DateTimeAfter*Rule` / `DateTimeBetweenRule` machinery
     * via a type-specific comparer. Pinning the runtime behaviour per
     * type guards against a per-type comparer regression that the
     * existing LocalDate-only tests wouldn't catch — for example, a
     * future refactor that accidentally compares `ZonedDateTime` by
     * wall-clock fields instead of by underlying instant.
     *
     * The cross-zone equal-instant test for `ZonedDateTime` is the
     * highest-value entry in this block — see its own docstring for
     * the motivating case.
     */
    describe("Comparison rules — runtime ordering across every datetime field type", () =>
    {
        describe("v.instant()", () =>
        {
            test(".after / .before — strict ordering by instant", async () =>
            {
                const reference = Instant.fromIso("2026-06-15T12:00:00Z");
                const afterSchema = v.schema({ when: v.instant().required().after(reference) });
                const beforeSchema = v.schema({ when: v.instant().required().before(reference) });

                expect((await afterSchema.validateWithoutThrow({ when: "2026-06-15T12:00:00Z" })).success).toBe(false);
                expect((await afterSchema.validateWithoutThrow({ when: "2026-06-15T12:00:01Z" })).success).toBe(true);
                expect((await beforeSchema.validateWithoutThrow({ when: "2026-06-15T12:00:00Z" })).success).toBe(false);
                expect((await beforeSchema.validateWithoutThrow({ when: "2026-06-15T11:59:59Z" })).success).toBe(true);
            });

            test(".afterOrEqual / .beforeOrEqual — equality counts as a match", async () =>
            {
                const reference = Instant.fromIso("2026-06-15T12:00:00Z");
                const afterOrEqualSchema = v.schema({ when: v.instant().required().afterOrEqual(reference) });
                const beforeOrEqualSchema = v.schema({ when: v.instant().required().beforeOrEqual(reference) });

                expect((await afterOrEqualSchema.validateWithoutThrow({ when: "2026-06-15T12:00:00Z" })).success).toBe(true);
                expect((await afterOrEqualSchema.validateWithoutThrow({ when: "2026-06-15T11:59:59Z" })).success).toBe(false);
                expect((await beforeOrEqualSchema.validateWithoutThrow({ when: "2026-06-15T12:00:00Z" })).success).toBe(true);
                expect((await beforeOrEqualSchema.validateWithoutThrow({ when: "2026-06-15T12:00:01Z" })).success).toBe(false);
            });

            test(".between is inclusive at both ends by default; { inclusive: false } excludes the upper", async () =>
            {
                const low = Instant.fromIso("2026-06-15T10:00:00Z");
                const high = Instant.fromIso("2026-06-15T14:00:00Z");
                const inclusive = v.schema({ when: v.instant().required().between(low, high) });
                const exclusive = v.schema({ when: v.instant().required().between(low, high, { inclusive: false }) });

                expect((await inclusive.validateWithoutThrow({ when: "2026-06-15T10:00:00Z" })).success).toBe(true);
                expect((await inclusive.validateWithoutThrow({ when: "2026-06-15T14:00:00Z" })).success).toBe(true);
                expect((await inclusive.validateWithoutThrow({ when: "2026-06-15T14:00:01Z" })).success).toBe(false);
                expect((await exclusive.validateWithoutThrow({ when: "2026-06-15T14:00:00Z" })).success).toBe(false);
            });
        });

        describe("v.localTime()", () =>
        {
            test(".after / .before — strict ordering across the clock face", async () =>
            {
                const reference = LocalTime.parse("09:00:00");
                const afterSchema = v.schema({ when: v.localTime().required().after(reference) });
                const beforeSchema = v.schema({ when: v.localTime().required().before(reference) });

                expect((await afterSchema.validateWithoutThrow({ when: "09:00:00" })).success).toBe(false);
                expect((await afterSchema.validateWithoutThrow({ when: "09:00:01" })).success).toBe(true);
                expect((await beforeSchema.validateWithoutThrow({ when: "09:00:00" })).success).toBe(false);
                expect((await beforeSchema.validateWithoutThrow({ when: "08:59:59" })).success).toBe(true);
            });

            test(".afterOrEqual / .beforeOrEqual — equality counts as a match", async () =>
            {
                const reference = LocalTime.parse("09:00:00");
                const afterOrEqualSchema = v.schema({ when: v.localTime().required().afterOrEqual(reference) });
                const beforeOrEqualSchema = v.schema({ when: v.localTime().required().beforeOrEqual(reference) });

                expect((await afterOrEqualSchema.validateWithoutThrow({ when: "09:00:00" })).success).toBe(true);
                expect((await afterOrEqualSchema.validateWithoutThrow({ when: "08:59:59" })).success).toBe(false);
                expect((await beforeOrEqualSchema.validateWithoutThrow({ when: "09:00:00" })).success).toBe(true);
                expect((await beforeOrEqualSchema.validateWithoutThrow({ when: "09:00:01" })).success).toBe(false);
            });

            test(".between is inclusive at both ends by default; { inclusive: false } excludes the upper", async () =>
            {
                const low = LocalTime.parse("09:00:00");
                const high = LocalTime.parse("17:00:00");
                const inclusive = v.schema({ when: v.localTime().required().between(low, high) });
                const exclusive = v.schema({ when: v.localTime().required().between(low, high, { inclusive: false }) });

                expect((await inclusive.validateWithoutThrow({ when: "09:00:00" })).success).toBe(true);
                expect((await inclusive.validateWithoutThrow({ when: "17:00:00" })).success).toBe(true);
                expect((await inclusive.validateWithoutThrow({ when: "17:00:01" })).success).toBe(false);
                expect((await exclusive.validateWithoutThrow({ when: "17:00:00" })).success).toBe(false);
            });
        });

        describe("v.localDateTime()", () =>
        {
            test(".after / .before — strict ordering across the wall-clock value", async () =>
            {
                const reference = LocalDateTime.parse("2026-06-15T12:00:00");
                const afterSchema = v.schema({ when: v.localDateTime().required().after(reference) });
                const beforeSchema = v.schema({ when: v.localDateTime().required().before(reference) });

                expect((await afterSchema.validateWithoutThrow({ when: "2026-06-15T12:00:00" })).success).toBe(false);
                expect((await afterSchema.validateWithoutThrow({ when: "2026-06-15T12:00:01" })).success).toBe(true);
                expect((await beforeSchema.validateWithoutThrow({ when: "2026-06-15T12:00:00" })).success).toBe(false);
                expect((await beforeSchema.validateWithoutThrow({ when: "2026-06-15T11:59:59" })).success).toBe(true);
            });

            test(".afterOrEqual / .beforeOrEqual — equality counts as a match", async () =>
            {
                const reference = LocalDateTime.parse("2026-06-15T12:00:00");
                const afterOrEqualSchema = v.schema({ when: v.localDateTime().required().afterOrEqual(reference) });
                const beforeOrEqualSchema = v.schema({ when: v.localDateTime().required().beforeOrEqual(reference) });

                expect((await afterOrEqualSchema.validateWithoutThrow({ when: "2026-06-15T12:00:00" })).success).toBe(true);
                expect((await afterOrEqualSchema.validateWithoutThrow({ when: "2026-06-15T11:59:59" })).success).toBe(false);
                expect((await beforeOrEqualSchema.validateWithoutThrow({ when: "2026-06-15T12:00:00" })).success).toBe(true);
                expect((await beforeOrEqualSchema.validateWithoutThrow({ when: "2026-06-15T12:00:01" })).success).toBe(false);
            });

            test(".between is inclusive at both ends by default; { inclusive: false } excludes the upper", async () =>
            {
                const low = LocalDateTime.parse("2026-06-15T09:00:00");
                const high = LocalDateTime.parse("2026-06-15T17:00:00");
                const inclusive = v.schema({ when: v.localDateTime().required().between(low, high) });
                const exclusive = v.schema({ when: v.localDateTime().required().between(low, high, { inclusive: false }) });

                expect((await inclusive.validateWithoutThrow({ when: "2026-06-15T09:00:00" })).success).toBe(true);
                expect((await inclusive.validateWithoutThrow({ when: "2026-06-15T17:00:00" })).success).toBe(true);
                expect((await inclusive.validateWithoutThrow({ when: "2026-06-15T17:00:01" })).success).toBe(false);
                expect((await exclusive.validateWithoutThrow({ when: "2026-06-15T17:00:00" })).success).toBe(false);
            });
        });

        describe("v.zonedDateTime()", () =>
        {
            test(".after / .before — strict ordering by underlying instant", async () =>
            {
                const reference = ZonedDateTime.fromIso("2026-06-15T12:00:00Z");
                const afterSchema = v.schema({ when: v.zonedDateTime().required().after(reference) });
                const beforeSchema = v.schema({ when: v.zonedDateTime().required().before(reference) });

                expect((await afterSchema.validateWithoutThrow({ when: "2026-06-15T12:00:00Z" })).success).toBe(false);
                expect((await afterSchema.validateWithoutThrow({ when: "2026-06-15T12:00:01Z" })).success).toBe(true);
                expect((await beforeSchema.validateWithoutThrow({ when: "2026-06-15T11:59:59Z" })).success).toBe(true);
            });

            test(".afterOrEqual / .beforeOrEqual — equality counts as a match", async () =>
            {
                const reference = ZonedDateTime.fromIso("2026-06-15T12:00:00Z");
                const afterOrEqualSchema = v.schema({ when: v.zonedDateTime().required().afterOrEqual(reference) });
                const beforeOrEqualSchema = v.schema({ when: v.zonedDateTime().required().beforeOrEqual(reference) });

                expect((await afterOrEqualSchema.validateWithoutThrow({ when: "2026-06-15T12:00:00Z" })).success).toBe(true);
                expect((await afterOrEqualSchema.validateWithoutThrow({ when: "2026-06-15T11:59:59Z" })).success).toBe(false);
                expect((await beforeOrEqualSchema.validateWithoutThrow({ when: "2026-06-15T12:00:00Z" })).success).toBe(true);
                expect((await beforeOrEqualSchema.validateWithoutThrow({ when: "2026-06-15T12:00:01Z" })).success).toBe(false);
            });

            test(".between is inclusive at both ends by default; { inclusive: false } excludes the upper", async () =>
            {
                const low = ZonedDateTime.fromIso("2026-06-15T10:00:00Z");
                const high = ZonedDateTime.fromIso("2026-06-15T14:00:00Z");
                const inclusive = v.schema({ when: v.zonedDateTime().required().between(low, high) });
                const exclusive = v.schema({ when: v.zonedDateTime().required().between(low, high, { inclusive: false }) });

                expect((await inclusive.validateWithoutThrow({ when: "2026-06-15T14:00:00Z" })).success).toBe(true);
                expect((await inclusive.validateWithoutThrow({ when: "2026-06-15T14:00:01Z" })).success).toBe(false);
                expect((await exclusive.validateWithoutThrow({ when: "2026-06-15T14:00:00Z" })).success).toBe(false);
            });

            /**
             * The headline ZonedDateTime regression guard.
             *
             * Two ZonedDateTime values can name the same absolute
             * moment through different wall-clock + offset
             * representations: `'2026-06-15T10:00:00Z'` and
             * `'2026-06-15T11:00:00+01:00'` are the same instant.
             * `ZonedDateTime.compareTo` orders by `epochMilliseconds`
             * (`ZonedDateTime.ts:376`), so the rule's bound parser
             * must produce a value the rule can compare *as an
             * instant* — equal-instant values must compare equal,
             * and `.afterOrEqual` / `.beforeOrEqual` must accept the
             * equality.
             *
             * Without this test, a future refactor that swapped
             * `compareTo` for a wall-clock comparer (treating the
             * two values as different because their hours differ)
             * would pass every other test in this file and
             * silently break a load-bearing semantic — calendar
             * invites that round-trip across zones would suddenly
             * report themselves as no-longer-equal to themselves.
             */
            test("two ZonedDateTime values naming the same instant in different zones compare equal", async () =>
            {
                // The bracket-suffix form is what makes this a
                // genuine cross-zone case: `tryFromIso` keeps the
                // original wall-clock fields and the IANA zone when
                // the input carries `[Zone]`, but normalises
                // offset-only inputs (e.g. `'…+01:00'` with no
                // bracket) into UTC. Without `[Europe/London]` the
                // resolved value would have `hour: 10, zone: 'UTC'`
                // — identical to the UTC reference — and a
                // wall-clock-based `compareTo` regression would
                // pass this test by coincidence.
                const utcReference = ZonedDateTime.fromIso("2026-06-15T10:00:00Z");
                // Wall-clock 11:00 in London (BST → UTC+01:00) is
                // the same absolute moment as 10:00 UTC. After
                // parsing, this value has `hour: 11, zone:
                // 'Europe/London'` — strictly different wall clock
                // and zone, identical underlying instant.
                const londonSameInstant = "2026-06-15T11:00:00+01:00[Europe/London]";

                // `.after(utcReference)` must REJECT the equal value
                // (strict ordering — equal is not after). A
                // wall-clock comparer would ACCEPT it here (11 > 10)
                // — that's the regression this assertion guards.
                const strictAfterSchema = v.schema({ when: v.zonedDateTime().required().after(utcReference) });
                const strictResult = await strictAfterSchema.validateWithoutThrow({ when: londonSameInstant });
                expect(strictResult.success).toBe(false);

                // `.afterOrEqual(utcReference)` must ACCEPT it
                // (equality counts). A wall-clock comparer would
                // still ACCEPT here (for the wrong reason — 11 > 10
                // is also `afterOrEqual`), so this assertion alone
                // isn't enough; it's the strict-after rejection
                // above that proves the comparer's equality
                // semantics are instant-based.
                const afterOrEqualSchema = v.schema({ when: v.zonedDateTime().required().afterOrEqual(utcReference) });
                const afterOrEqualResult = await afterOrEqualSchema.validateWithoutThrow({ when: londonSameInstant });
                expect(afterOrEqualResult.success).toBe(true);

                // `.beforeOrEqual(utcReference)` must ACCEPT it too —
                // the equal-instant value sits exactly on both
                // "or equal" boundaries simultaneously. A
                // wall-clock comparer would REJECT here (11 > 10
                // is not "before or equal"), so this is the
                // second independent witness that the comparer
                // uses instant semantics.
                const beforeOrEqualSchema = v.schema({ when: v.zonedDateTime().required().beforeOrEqual(utcReference) });
                const beforeOrEqualResult = await beforeOrEqualSchema.validateWithoutThrow({ when: londonSameInstant });
                expect(beforeOrEqualResult.success).toBe(true);
            });
        });

        describe("v.duration()", () =>
        {
            test(".after / .before — strict ordering by approximate total length", async () =>
            {
                const reference = Duration.ofHours(1);
                const afterSchema = v.schema({ when: v.duration().required().after(reference) });
                const beforeSchema = v.schema({ when: v.duration().required().before(reference) });

                expect((await afterSchema.validateWithoutThrow({ when: "PT1H" })).success).toBe(false);
                expect((await afterSchema.validateWithoutThrow({ when: "PT2H" })).success).toBe(true);
                expect((await beforeSchema.validateWithoutThrow({ when: "PT1H" })).success).toBe(false);
                expect((await beforeSchema.validateWithoutThrow({ when: "PT30M" })).success).toBe(true);
            });

            test(".afterOrEqual / .beforeOrEqual — equality counts as a match", async () =>
            {
                const reference = Duration.ofHours(1);
                const afterOrEqualSchema = v.schema({ when: v.duration().required().afterOrEqual(reference) });
                const beforeOrEqualSchema = v.schema({ when: v.duration().required().beforeOrEqual(reference) });

                expect((await afterOrEqualSchema.validateWithoutThrow({ when: "PT1H" })).success).toBe(true);
                expect((await afterOrEqualSchema.validateWithoutThrow({ when: "PT30M" })).success).toBe(false);
                expect((await beforeOrEqualSchema.validateWithoutThrow({ when: "PT1H" })).success).toBe(true);
                expect((await beforeOrEqualSchema.validateWithoutThrow({ when: "PT2H" })).success).toBe(false);
            });

            test(".between is inclusive at both ends by default; { inclusive: false } excludes the upper", async () =>
            {
                const low = Duration.ofMinutes(15);
                const high = Duration.ofHours(8);
                const inclusive = v.schema({ when: v.duration().required().between(low, high) });
                const exclusive = v.schema({ when: v.duration().required().between(low, high, { inclusive: false }) });

                expect((await inclusive.validateWithoutThrow({ when: "PT15M" })).success).toBe(true);
                expect((await inclusive.validateWithoutThrow({ when: "PT8H" })).success).toBe(true);
                expect((await inclusive.validateWithoutThrow({ when: "PT9H" })).success).toBe(false);
                expect((await exclusive.validateWithoutThrow({ when: "PT8H" })).success).toBe(false);
            });
        });
    });

    /**
     * Regression: when a datetime field was constructed with a custom
     * `{ format }`, the string-bound parser used by every comparison
     * rule (`after`, `before`, `afterOrEqual`, `beforeOrEqual`,
     * `between`) silently ignored the configured format and fell
     * through to the canonical ISO parser. A schema author who typed
     * a bound string in the same shape they configured the field for
     * (the natural thing to do) would see "Cannot compare to
     * :reference because it is not provided" with no clue why — the
     * bound parsed to `null`, the rule reported the bound as
     * missing, and there was no surface to debug it from.
     *
     * The fix makes the bound parser an instance member that mirrors
     * the field's `coerceInput` string-parse branch exactly: format
     * is honoured when configured, precision-rejection rules apply
     * the same way, and ISO is the fallback only when no format is
     * configured. Bounds and inputs now share one source of truth.
     */
    describe("Comparison-rule string bounds — honouring the field's configured { format }", () =>
    {
        beforeAll(() =>
        {
            const repository = installTestConfigRepository();
            repository.set("app.locale", "en-GB");
            repository.set("app.timezone", "UTC");
        });

        afterAll(() =>
        {
            clearGlobalConfigState();
        });

        test("v.localDate({ format: 'dd/MM/yyyy' }).after('09/05/2024') parses the bound in the same format", async () =>
        {
            // The bound string "09/05/2024" reads as 9 May 2024 only
            // through the field's configured format. Under the old
            // bug the rule would have ISO-parsed it (→ null) and
            // reported "Cannot compare to :reference"; with the fix
            // the bound resolves to a real LocalDate and ordering
            // comparisons run normally.
            const schema = v.schema({
                when: v.localDate({ format: "dd/MM/yyyy" }).required().after("09/05/2024"),
            });

            const after = await schema.validateWithoutThrow({ when: "10/05/2024" });
            expect(after.success).toBe(true);

            const before = await schema.validateWithoutThrow({ when: "08/05/2024" });
            expect(before.success).toBe(false);
            if (!before.success)
            {
                // The error must be the actual ordering message — NOT
                // the "Cannot compare to :reference because it is
                // not provided" we'd see if the bound failed to
                // parse. Pinning the message string here is what
                // proves the regression is fixed; a generic
                // `success: false` could pass for the wrong reason.
                expect(before.errors.first().when).toContain("Must be after");
            }
        });

        test("v.localDate({ format }) rejects an ISO-shaped bound — bounds mirror input strictness", async () =>
        {
            // Symmetry check: a format-configured field's input
            // parser does NOT fall back to ISO, so neither does the
            // bound parser. A schema author who mixes shapes gets a
            // clear failure rather than a silent ISO acceptance.
            // Pinning this side of the contract guards against a
            // well-intentioned "be liberal" patch that would
            // reintroduce the original confusion.
            const schema = v.schema({
                when: v.localDate({ format: "dd/MM/yyyy" }).required().after("2024-05-09"),
            });

            const result = await schema.validateWithoutThrow({ when: "10/05/2024" });
            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().when).toContain("not provided");
            }
        });

        test("v.instant({ format }) honours both format and precision on bounds", async () =>
        {
            // The precision-aware fields (Instant, LocalDateTime,
            // LocalTime) share an extra branch in coerceInput that
            // rejects sub-second inputs when precision === 'seconds'.
            // The bound parser must apply the same rule — otherwise
            // a bound like '2024-05-09T12:00:00.500' would slip past
            // the field's own precision contract just by being on
            // the right-hand side of an .after(...) call.
            const schema = v.schema({
                when: v.instant({ format: "yyyy-MM-dd'T'HH:mm:ss", precision: "seconds" })
                    .required()
                    .after("2024-05-09T12:00:00"),
            });

            const after = await schema.validateWithoutThrow({ when: "2024-05-09T12:00:01" });
            expect(after.success).toBe(true);

            // Same field with a bound that violates the precision —
            // the format string captures milliseconds via SSS, but
            // the field is locked to seconds; the bound parser
            // returns null and the rule reports the bound as
            // missing.
            const schemaWithMillisBound = v.schema({
                when: v.instant({ format: "yyyy-MM-dd'T'HH:mm:ss.SSS", precision: "seconds" })
                    .required()
                    .after("2024-05-09T12:00:00.500"),
            });
            const millisBound = await schemaWithMillisBound.validateWithoutThrow({ when: "2024-05-09T12:00:01.000" });
            expect(millisBound.success).toBe(false);
            if (!millisBound.success)
            {
                expect(millisBound.errors.first().when).toContain("not provided");
            }
        });

        test("v.localDateTime({ format }) parses string bounds in the configured format", async () =>
        {
            const schema = v.schema({
                when: v.localDateTime({ format: "dd/MM/yyyy HH:mm" }).required().before("15/06/2026 12:00"),
            });

            const before = await schema.validateWithoutThrow({ when: "15/06/2026 11:59" });
            expect(before.success).toBe(true);

            const equal = await schema.validateWithoutThrow({ when: "15/06/2026 12:00" });
            expect(equal.success).toBe(false);
            if (!equal.success)
            {
                expect(equal.errors.first().when).toContain("Must be before");
            }
        });

        test("v.localTime({ format }) parses string bounds in the configured format", async () =>
        {
            const schema = v.schema({
                when: v.localTime({ format: "h:mm a" }).required().afterOrEqual("9:00 AM"),
            });

            const after = await schema.validateWithoutThrow({ when: "10:30 AM" });
            expect(after.success).toBe(true);

            const before = await schema.validateWithoutThrow({ when: "8:59 AM" });
            expect(before.success).toBe(false);
            if (!before.success)
            {
                // The message must be the actual ordering message
                // ("on or after :reference") — proving the bound
                // resolved correctly. A `"not provided"` here would
                // mean the bound failed to parse, which is the
                // exact regression this test exists to catch.
                expect(before.errors.first().when).toContain("Must be on or after");
            }
        });

        test("v.zonedDateTime({ format }) parses string bounds in the configured format", async () =>
        {
            // ZonedDateTime is the most subtle case — bounds without
            // a bracket-zone resolve through the configured default
            // zone (app.timezone), same as inputs. Without the fix
            // the bound parser would ISO-parse '09/05/2024 12:00'
            // (which fails because slashes aren't ISO), the rule
            // would surface "Cannot compare", and the user would
            // never see the actual ordering check.
            const schema = v.schema({
                when: v.zonedDateTime({ format: "dd/MM/yyyy HH:mm" }).required().after("09/05/2024 12:00"),
            });

            const after = await schema.validateWithoutThrow({ when: "09/05/2024 13:00" });
            expect(after.success).toBe(true);

            const before = await schema.validateWithoutThrow({ when: "09/05/2024 11:00" });
            expect(before.success).toBe(false);
            if (!before.success)
            {
                expect(before.errors.first().when).toContain("Must be after");
            }
        });

        test("v.localDate({ format }) honours its format on field-reference bounds too", async () =>
        {
            // FieldReference bounds flow through the same parser as
            // literal-string bounds when the resolved value is a
            // string. Two format-configured fields cross-referencing
            // each other must both work — the schema author shouldn't
            // have to think about whether the bound came from a
            // literal or a reference.
            const schema = v.schema({
                startsAt: v.localDate({ format: "dd/MM/yyyy" }).required(),
                endsAt: v.localDate({ format: "dd/MM/yyyy" }).required().after(v.ref("startsAt")),
            });

            const good = await schema.validateWithoutThrow({ startsAt: "09/05/2024", endsAt: "10/05/2024" });
            expect(good.success).toBe(true);

            const bad = await schema.validateWithoutThrow({ startsAt: "09/05/2024", endsAt: "08/05/2024" });
            expect(bad.success).toBe(false);
        });
    });

    describe("v.ref(...) on datetime comparisons (via v.localDate())", () =>
    {
        test(".after(v.ref('startsAt')) enforces strict-after across two date fields", async () =>
        {
            const schema = v.schema({
                startsAt: v.localDate().required(),
                endsAt: v.localDate().required().after(v.ref("startsAt")),
            });

            const good = await schema.validateWithoutThrow({ startsAt: "2026-06-15", endsAt: "2026-06-16" });
            const bad = await schema.validateWithoutThrow({ startsAt: "2026-06-15", endsAt: "2026-06-14" });

            expect(good.success).toBe(true);
            expect(bad.success).toBe(false);
        });

        test(".between(v.ref('low'), v.ref('high')) resolves both bounds from the root payload", async () =>
        {
            const schema = v.schema({
                low: v.localDate().required(),
                high: v.localDate().required(),
                when: v.localDate().required().between(v.ref("low"), v.ref("high")),
            });

            const inside = await schema.validateWithoutThrow({
                low: "2026-06-10",
                high: "2026-06-20",
                when: "2026-06-15",
            });
            const outside = await schema.validateWithoutThrow({
                low: "2026-06-10",
                high: "2026-06-20",
                when: "2026-06-25",
            });

            expect(inside.success).toBe(true);
            expect(outside.success).toBe(false);
        });

        test("a ref pointing at a missing field produces a 'cannot compare' message", async () =>
        {
            const schema = v.schema({
                when: v.localDate().required().after(v.ref("startsAt")),
            });

            const result = await schema.validateWithoutThrow({ when: "2026-06-15" });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.first().when).toContain("Cannot compare to startsAt");
            }
        });
    });

    describe("Presence + nullability (via v.localDate())", () =>
    {
        test(".optional() lets the field be absent without erroring", async () =>
        {
            const schema = v.schema({ when: v.localDate().optional() });

            const result = await schema.validateWithoutThrow({});

            expect(result.success).toBe(true);
        });

        test(".nullable() accepts explicit null", async () =>
        {
            const schema = v.schema({ when: v.localDate().nullable() });

            const result = await schema.validateWithoutThrow({ when: null });

            expect(result.success).toBe(true);
        });
    });

    describe("Per-validator coercion smoke tests", () =>
    {
        test("v.instant() accepts ISO 8601 with offset and returns an Instant", async () =>
        {
            const schema = v.schema({ when: v.instant().required() });

            const result = await schema.validateWithoutThrow({ when: "2026-06-15T10:00:00Z" });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data.when).toBeInstanceOf(Instant);
            }
        });

        test("v.instant() rejects ISO without a mandatory offset", async () =>
        {
            const schema = v.schema({ when: v.instant().required() });

            // No `Z`, no `±HH:MM` — ambiguous about which global moment
            // it names, so the strict parser rejects it.
            const result = await schema.validateWithoutThrow({ when: "2026-06-15T10:00:00" });

            expect(result.success).toBe(false);
        });

        test("v.localTime() accepts HH:mm:ss and returns a LocalTime", async () =>
        {
            const schema = v.schema({ when: v.localTime().required() });

            const result = await schema.validateWithoutThrow({ when: "10:30:00" });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data.when).toBeInstanceOf(LocalTime);
            }
        });

        test("v.localDateTime() accepts ISO without offset and returns a LocalDateTime", async () =>
        {
            const schema = v.schema({ when: v.localDateTime().required() });

            const result = await schema.validateWithoutThrow({ when: "2026-06-15T10:30:00" });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data.when).toBeInstanceOf(LocalDateTime);
            }
        });

        test("v.zonedDateTime() accepts ISO with offset and returns a ZonedDateTime", async () =>
        {
            const schema = v.schema({ when: v.zonedDateTime().required() });

            const result = await schema.validateWithoutThrow({ when: "2026-06-15T10:00:00+01:00" });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data.when).toBeInstanceOf(ZonedDateTime);
            }
        });

        test("v.zonedDateTime({ requireZoneSuffix: true }) rejects inputs without the [Zone] bracket suffix", async () =>
        {
            const schema = v.schema({
                when: v.zonedDateTime({ requireZoneSuffix: true }).required(),
            });

            const withoutBracket = await schema.validateWithoutThrow({ when: "2026-06-15T10:00:00+01:00" });
            const withBracket = await schema.validateWithoutThrow({
                when: "2026-06-15T10:00:00+01:00[Europe/London]",
            });

            expect(withoutBracket.success).toBe(false);
            expect(withBracket.success).toBe(true);
        });

        test("v.duration() accepts ISO 8601 duration strings and returns a Duration", async () =>
        {
            const schema = v.schema({ when: v.duration().required() });

            const result = await schema.validateWithoutThrow({ when: "PT2H30M" });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data.when).toBeInstanceOf(Duration);
            }
        });

        test("v.duration({ allowCalendarUnits: false }) rejects durations carrying year or month components", async () =>
        {
            const schema = v.schema({
                when: v.duration({ allowCalendarUnits: false }).required(),
            });

            const calendar = await schema.validateWithoutThrow({ when: "P1Y" });
            const wallClock = await schema.validateWithoutThrow({ when: "PT2H" });

            expect(calendar.success).toBe(false);
            expect(wallClock.success).toBe(true);
        });
    });

    describe("precision option enforcement under both ISO and { format } parsing paths", () =>
    {
        // Regression: when a `{ format }` token was supplied, the
        // coercion path returned early via `parseWithFormat` and never
        // reached the precision check that lives on the ISO branch.
        // A declaration like
        //
        //   v.instant({ format: "yyyy-MM-dd HH:mm:ss.SSS", precision: "seconds" })
        //
        // would silently accept sub-second inputs, contradicting both
        // option names. The fix moves the precision check inside the
        // adapter-parsed path (it inspects the always-populated
        // `millisecond` field on the parsed fields) so the constraint
        // is enforced regardless of which parser ran.
        //
        // The bug existed in three fields:
        //   - `InstantField`
        //   - `LocalTimeField`
        //   - `LocalDateTimeField`
        //
        // Each is pinned below — both the bug case (sub-second input
        // with `precision: 'seconds'` must reject) and the happy path
        // (the same format with second-precision input must accept,
        // and the default `'milliseconds'` precision must accept
        // sub-second input under a fractional-token format).

        beforeAll(() =>
        {
            // `parseWithFormat` reads `config('app.locale')` via
            // `resolveDefaultLocale()` so locale-aware tokens are
            // deterministic. The unit runner doesn't bootstrap the
            // full app — install a minimal repository matching the
            // production default.
            const repository = installTestConfigRepository();
            repository.set("app.locale", "en-GB");
        });

        afterAll(() =>
        {
            clearGlobalConfigState();
        });

        describe("v.instant({ format, precision })", () =>
        {
            test("rejects sub-second input under { format, precision: 'seconds' } — the regression", async () =>
            {
                const schema = v.schema({
                    when: v.instant({
                        format: "yyyy-MM-dd HH:mm:ss.SSS",
                        precision: "seconds",
                    }).required(),
                });

                const result = await schema.validateWithoutThrow({ when: "2026-06-15 10:00:00.123" });

                expect(result.success).toBe(false);
            });

            test("accepts second-precision input under the same { format, precision: 'seconds' }", async () =>
            {
                // Same schema, same format token (millisecond capacity
                // permitted by the grammar) but the *input* carries
                // no sub-second information — the resolved millisecond
                // field is 0, so the precision constraint is satisfied.
                const schema = v.schema({
                    when: v.instant({
                        format: "yyyy-MM-dd HH:mm:ss.SSS",
                        precision: "seconds",
                    }).required(),
                });

                const result = await schema.validateWithoutThrow({ when: "2026-06-15 10:00:00.000" });

                expect(result.success).toBe(true);
                if (result.success)
                {
                    expect(result.data.when).toBeInstanceOf(Instant);
                }
            });

            test("the default `precision: 'milliseconds'` still accepts sub-second input under a fractional format", async () =>
            {
                // The fix must not over-correct — when `precision`
                // is the default `'milliseconds'`, sub-second inputs
                // continue to flow through unchanged.
                const schema = v.schema({
                    when: v.instant({ format: "yyyy-MM-dd HH:mm:ss.SSS" }).required(),
                });

                const result = await schema.validateWithoutThrow({ when: "2026-06-15 10:00:00.123" });

                expect(result.success).toBe(true);
            });

            test("format without a fractional token + `precision: 'seconds'` accepts cleanly (millisecond field defaults to 0)", async () =>
            {
                // No `.SSS` in the format token, so Luxon can't surface
                // any sub-second information from the input. The
                // adapter still returns `millisecond: 0`, and the
                // precision check passes — proving the check is
                // tied to the *resolved* millisecond, not the format
                // shape.
                const schema = v.schema({
                    when: v.instant({
                        format: "yyyy-MM-dd HH:mm:ss",
                        precision: "seconds",
                    }).required(),
                });

                const result = await schema.validateWithoutThrow({ when: "2026-06-15 10:00:00" });

                expect(result.success).toBe(true);
            });
        });

        describe("v.localTime({ format, precision })", () =>
        {
            test("rejects sub-second input under { format, precision: 'seconds' }", async () =>
            {
                const schema = v.schema({
                    when: v.localTime({
                        format: "HH:mm:ss.SSS",
                        precision: "seconds",
                    }).required(),
                });

                const result = await schema.validateWithoutThrow({ when: "10:30:00.500" });

                expect(result.success).toBe(false);
            });

            test("accepts second-precision input under { format, precision: 'seconds' }", async () =>
            {
                const schema = v.schema({
                    when: v.localTime({
                        format: "HH:mm:ss.SSS",
                        precision: "seconds",
                    }).required(),
                });

                const result = await schema.validateWithoutThrow({ when: "10:30:00.000" });

                expect(result.success).toBe(true);
                if (result.success)
                {
                    expect(result.data.when).toBeInstanceOf(LocalTime);
                }
            });

            test("default precision under a fractional format accepts sub-second input", async () =>
            {
                const schema = v.schema({
                    when: v.localTime({ format: "HH:mm:ss.SSS" }).required(),
                });

                const result = await schema.validateWithoutThrow({ when: "10:30:00.500" });

                expect(result.success).toBe(true);
            });
        });

        describe("v.localDateTime({ format, precision })", () =>
        {
            test("rejects sub-second input under { format, precision: 'seconds' }", async () =>
            {
                const schema = v.schema({
                    when: v.localDateTime({
                        format: "yyyy-MM-dd HH:mm:ss.SSS",
                        precision: "seconds",
                    }).required(),
                });

                const result = await schema.validateWithoutThrow({ when: "2026-06-15 10:30:00.500" });

                expect(result.success).toBe(false);
            });

            test("accepts second-precision input under { format, precision: 'seconds' }", async () =>
            {
                const schema = v.schema({
                    when: v.localDateTime({
                        format: "yyyy-MM-dd HH:mm:ss.SSS",
                        precision: "seconds",
                    }).required(),
                });

                const result = await schema.validateWithoutThrow({ when: "2026-06-15 10:30:00.000" });

                expect(result.success).toBe(true);
                if (result.success)
                {
                    expect(result.data.when).toBeInstanceOf(LocalDateTime);
                }
            });

            test("default precision under a fractional format accepts sub-second input", async () =>
            {
                const schema = v.schema({
                    when: v.localDateTime({ format: "yyyy-MM-dd HH:mm:ss.SSS" }).required(),
                });

                const result = await schema.validateWithoutThrow({ when: "2026-06-15 10:30:00.500" });

                expect(result.success).toBe(true);
            });
        });

        describe("ISO-path precision enforcement — paired accept/reject contract", () =>
        {
            // Regression: the `precision` option on the ISO-parsing
            // path had ZERO direct test coverage. The user-visible
            // contract — `precision: 'seconds'` rejects strings that
            // carry a fractional-second component — was the kind of
            // documented promise a refactor could silently break with
            // no test to catch it. A regression that dropped the
            // `ISO_HAS_FRACTIONAL_SECOND` regex guard, or routed the
            // ISO branch around the precision check, would start
            // accepting `'2026-06-15T10:00:00.123Z'` on a field that
            // was explicitly configured to reject sub-second precision,
            // with no test failing.
            //
            // The block below pins both sides of the contract — the
            // rejection AND the acceptance — for each of the three
            // affected types. Pairing is essential: a one-sided test
            // ("does it reject .123Z?") would pass even if the
            // validator rejected *every* input, including the valid
            // ones. Asserting both makes the contract observable.

            describe("v.instant({ precision })", () =>
            {
                test("rejects fractional-second input under precision: 'seconds'", async () =>
                {
                    const schema = v.schema({
                        when: v.instant({ precision: "seconds" }).required(),
                    });

                    const result = await schema.validateWithoutThrow({ when: "2024-05-09T12:00:00.123Z" });

                    expect(result.success).toBe(false);
                    if (!result.success)
                    {
                        expect(result.errors.first().when).toBe(
                            "The when field must be a valid ISO 8601 instant."
                        );
                    }
                });

                test("accepts second-precision input under the same option — the paired half", async () =>
                {
                    // Same schema, same option — different input.
                    // The two cases together prove the validator is
                    // discriminating on input shape, not blanket-
                    // rejecting every input.
                    const schema = v.schema({
                        when: v.instant({ precision: "seconds" }).required(),
                    });

                    const result = await schema.validateWithoutThrow({ when: "2024-05-09T12:00:00Z" });

                    expect(result.success).toBe(true);
                    if (result.success)
                    {
                        expect(result.data.when).toBeInstanceOf(Instant);
                    }
                });

                test("rejects '.000Z' even though the fractional value is zero — precision is about *shape*", async () =>
                {
                    // Boundary case: the input carries a fractional
                    // component, but the value is 0. A regex guard
                    // that filtered on parsed millisecond value
                    // (instead of input shape) would accept this and
                    // be wrong — the input still claims millisecond
                    // precision in its written form.
                    const schema = v.schema({
                        when: v.instant({ precision: "seconds" }).required(),
                    });

                    const result = await schema.validateWithoutThrow({ when: "2024-05-09T12:00:00.000Z" });

                    expect(result.success).toBe(false);
                });

                test("accepts the offset form '+HH:MM' (not just Z) under precision: 'seconds'", async () =>
                {
                    // The ISO_HAS_FRACTIONAL_SECOND lookahead handles
                    // both `Z` and `[+-]HH:MM` terminators. Pinning
                    // the offset form proves the precision check
                    // doesn't accidentally narrow itself to UTC-only
                    // inputs.
                    const schema = v.schema({
                        when: v.instant({ precision: "seconds" }).required(),
                    });

                    const result = await schema.validateWithoutThrow({ when: "2024-05-09T12:00:00+01:00" });

                    expect(result.success).toBe(true);
                });

                test("rejects fractional input with offset form '+HH:MM' too", async () =>
                {
                    // Same reasoning from the other side: the
                    // fractional-rejection check applies regardless
                    // of which offset terminator follows.
                    const schema = v.schema({
                        when: v.instant({ precision: "seconds" }).required(),
                    });

                    const result = await schema.validateWithoutThrow({ when: "2024-05-09T12:00:00.123+01:00" });

                    expect(result.success).toBe(false);
                });

                test("default precision (omitted option) accepts fractional input — the lenient default", async () =>
                {
                    // Regression guard for the opposite direction: a
                    // future refactor that defaulted to `'seconds'`
                    // instead of `'milliseconds'` would silently
                    // tighten every Voltis app that didn't explicitly
                    // configure precision.
                    const schema = v.schema({
                        when: v.instant().required(),
                    });

                    const result = await schema.validateWithoutThrow({ when: "2024-05-09T12:00:00.123Z" });

                    expect(result.success).toBe(true);
                });

                test("explicit `precision: 'milliseconds'` accepts fractional input", async () =>
                {
                    // Same as the default-precision case, but with
                    // the option declared explicitly. Pin both to
                    // catch a refactor that broke either side.
                    const schema = v.schema({
                        when: v.instant({ precision: "milliseconds" }).required(),
                    });

                    const result = await schema.validateWithoutThrow({ when: "2024-05-09T12:00:00.123Z" });

                    expect(result.success).toBe(true);
                });
            });

            describe("v.localTime({ precision })", () =>
            {
                test("rejects fractional-second input", async () =>
                {
                    const schema = v.schema({
                        when: v.localTime({ precision: "seconds" }).required(),
                    });

                    const result = await schema.validateWithoutThrow({ when: "10:30:00.500" });

                    expect(result.success).toBe(false);
                });

                test("accepts second-precision input under the same option", async () =>
                {
                    const schema = v.schema({
                        when: v.localTime({ precision: "seconds" }).required(),
                    });

                    const result = await schema.validateWithoutThrow({ when: "10:30:00" });

                    expect(result.success).toBe(true);
                    if (result.success)
                    {
                        expect(result.data.when).toBeInstanceOf(LocalTime);
                    }
                });

                test("rejects '.000' fractional zero — same shape-based contract as Instant", async () =>
                {
                    const schema = v.schema({
                        when: v.localTime({ precision: "seconds" }).required(),
                    });

                    const result = await schema.validateWithoutThrow({ when: "10:30:00.000" });

                    expect(result.success).toBe(false);
                });

                test("default precision accepts fractional input", async () =>
                {
                    const schema = v.schema({ when: v.localTime().required() });

                    const result = await schema.validateWithoutThrow({ when: "10:30:00.500" });

                    expect(result.success).toBe(true);
                });
            });

            describe("v.localDateTime({ precision })", () =>
            {
                test("rejects fractional-second input", async () =>
                {
                    const schema = v.schema({
                        when: v.localDateTime({ precision: "seconds" }).required(),
                    });

                    const result = await schema.validateWithoutThrow({ when: "2024-05-09T12:00:00.500" });

                    expect(result.success).toBe(false);
                });

                test("accepts second-precision input under the same option", async () =>
                {
                    const schema = v.schema({
                        when: v.localDateTime({ precision: "seconds" }).required(),
                    });

                    const result = await schema.validateWithoutThrow({ when: "2024-05-09T12:00:00" });

                    expect(result.success).toBe(true);
                    if (result.success)
                    {
                        expect(result.data.when).toBeInstanceOf(LocalDateTime);
                    }
                });

                test("rejects '.000' fractional zero", async () =>
                {
                    const schema = v.schema({
                        when: v.localDateTime({ precision: "seconds" }).required(),
                    });

                    const result = await schema.validateWithoutThrow({ when: "2024-05-09T12:00:00.000" });

                    expect(result.success).toBe(false);
                });

                test("default precision accepts fractional input", async () =>
                {
                    const schema = v.schema({ when: v.localDateTime().required() });

                    const result = await schema.validateWithoutThrow({ when: "2024-05-09T12:00:00.500" });

                    expect(result.success).toBe(true);
                });
            });
        });
    });

    describe("v.zonedDateTime() — { format, requireZoneSuffix } interaction", () =>
    {
        // Regression: the `requireZoneSuffix` constraint used to live
        // only on the canonical ISO branch of `coerceInput`. When a
        // `{ format }` option was also supplied, the format-parse
        // branch ran instead and the suffix requirement was silently
        // ignored — a caller writing
        //
        //   v.zonedDateTime({ format: '...', requireZoneSuffix: true })
        //
        // would accept inputs with no bracket suffix at all, in direct
        // contradiction of the option's JSDoc promise of "round-trippable
        // zone identity rather than a synthetic UTC fallback".
        //
        // The fix lifts the shape check above the parser branch (so the
        // constraint is enforced regardless of which parser runs), AND
        // teaches `parseWithFormat` to *honour* the bracket zone when
        // present — extracting it from the input, stripping it before
        // the format parse, and using it as the resulting ZonedDateTime's
        // zone. Without the strip step the format parser would reject
        // the trailing bracket as junk (Voltis format tokens have no
        // IANA-zone token), making the combination effectively unusable.
        //
        // Both halves are pinned below — the shape-check enforcement
        // and the zone-extraction behaviour.

        beforeAll(() =>
        {
            // `parseWithFormat` reads `config('app.locale')` for
            // locale-aware tokens AND `config('app.timezone')` for the
            // no-bracket default-zone fallback. Install both so the
            // tests are deterministic.
            const repository = installTestConfigRepository();
            repository.set("app.locale", "en-GB");
            repository.set("app.timezone", "UTC");
        });

        afterAll(() =>
        {
            clearGlobalConfigState();
        });

        describe("happy paths", () =>
        {
            test("{ format, requireZoneSuffix: true } accepts input with a valid bracket zone", async () =>
            {
                // The both-options-combined case: input has the
                // required bracket, parse succeeds.
                const schema = v.schema({
                    when: v.zonedDateTime({
                        format: "yyyy-MM-dd HH:mm:ss",
                        requireZoneSuffix: true,
                    }).required(),
                });

                const result = await schema.validateWithoutThrow({
                    when: "2026-06-15 10:00:00[Europe/London]",
                });

                expect(result.success).toBe(true);
                if (result.success)
                {
                    expect(result.data.when).toBeInstanceOf(ZonedDateTime);
                }
            });

            test("the bracket zone is honoured — not silently replaced by the default zone", async () =>
            {
                // Distinct from "happy path accepts": this pins that
                // the *zone* on the resulting ZonedDateTime is the one
                // from the bracket, not the configured default. The
                // old fallback would have produced a UTC ZonedDateTime
                // even on a `[Europe/London]` input.
                const schema = v.schema({
                    when: v.zonedDateTime({
                        format: "yyyy-MM-dd HH:mm:ss",
                        requireZoneSuffix: true,
                    }).required(),
                });

                const result = await schema.validateWithoutThrow({
                    when: "2026-06-15 10:00:00[Europe/London]",
                });

                expect(result.success).toBe(true);
                if (result.success)
                {
                    expect(result.data.when.zone).toBe(LONDON);
                }
            });

            test("the wall-clock fields come from the format parser (zone does not shift them)", async () =>
            {
                // Voltis interprets the wall-clock fields *in the
                // resolved zone*, so "10:00:00[Europe/London]" produces
                // a ZonedDateTime whose `.hour` is 10 (not 10 - offset).
                // A regression that mis-anchored the parse to UTC
                // would produce different hour/instant values.
                const schema = v.schema({
                    when: v.zonedDateTime({
                        format: "yyyy-MM-dd HH:mm:ss",
                        requireZoneSuffix: true,
                    }).required(),
                });

                const result = await schema.validateWithoutThrow({
                    when: "2026-06-15 10:00:00[Europe/London]",
                });

                expect(result.success).toBe(true);
                if (result.success)
                {
                    const zoned = result.data.when;
                    expect(zoned.year).toBe(2026);
                    expect(zoned.month).toBe(6);
                    expect(zoned.day).toBe(15);
                    expect(zoned.hour).toBe(10);
                    expect(zoned.minute).toBe(0);
                    expect(zoned.zone).toBe(LONDON);
                }
            });

            test("{ format } without requireZoneSuffix accepts a bracket and honours its zone", async () =>
            {
                // Even without `requireZoneSuffix`, a bracket in the
                // input is meaningful — it should be honoured rather
                // than rejected as junk. Previously a bracketed input
                // under `{ format }` would silently fail the Luxon
                // parse because the trailing bracket didn't match the
                // format. Now the bracket is split off cleanly.
                const schema = v.schema({
                    when: v.zonedDateTime({
                        format: "yyyy-MM-dd HH:mm:ss",
                    }).required(),
                });

                const result = await schema.validateWithoutThrow({
                    when: "2026-06-15 10:00:00[America/New_York]",
                });

                expect(result.success).toBe(true);
                if (result.success)
                {
                    expect(result.data.when.zone).toBe(NEW_YORK);
                }
            });

            test("{ format } without requireZoneSuffix and no bracket falls back to the configured default zone", async () =>
            {
                // Regression guard: the no-bracket path under
                // `{ format }` must still use `config('app.timezone')`
                // (set to 'UTC' in this suite). The fix must not break
                // the existing "no bracket → default zone" semantics.
                const schema = v.schema({
                    when: v.zonedDateTime({
                        format: "yyyy-MM-dd HH:mm:ss",
                    }).required(),
                });

                const result = await schema.validateWithoutThrow({
                    when: "2026-06-15 10:00:00",
                });

                expect(result.success).toBe(true);
                if (result.success)
                {
                    expect(result.data.when.zone).toBe(UTC);
                }
            });

            test("a pre-built ZonedDateTime instance bypasses the suffix check", async () =>
            {
                // `requireZoneSuffix` is a constraint on the raw input
                // *string* shape — an instance already carries a zone
                // and has no string form to inspect, so it must pass
                // through unchanged. This guards against a regression
                // that would reflexively apply the shape check to
                // every value, including non-strings.
                const schema = v.schema({
                    when: v.zonedDateTime({
                        format: "yyyy-MM-dd HH:mm:ss",
                        requireZoneSuffix: true,
                    }).required(),
                });
                const instance = ZonedDateTime.fromIso(
                    "2026-06-15T10:00:00+01:00[Europe/London]"
                );

                const result = await schema.validateWithoutThrow({ when: instance });

                expect(result.success).toBe(true);
                if (result.success)
                {
                    expect(result.data.when).toBe(instance);
                }
            });
        });

        describe("error paths — silent acceptance is no longer possible", () =>
        {
            test("{ format, requireZoneSuffix: true } rejects input without a bracket suffix", async () =>
            {
                // This is the case that used to silently succeed under
                // the old code. With the fix, the shape check runs
                // before the format-parse branch, so this rejects.
                const schema = v.schema({
                    when: v.zonedDateTime({
                        format: "yyyy-MM-dd HH:mm:ss",
                        requireZoneSuffix: true,
                    }).required(),
                });

                const result = await schema.validateWithoutThrow({
                    when: "2026-06-15 10:00:00",
                });

                expect(result.success).toBe(false);
                if (!result.success)
                {
                    expect(result.errors.first().when).toBe(
                        "The when field must be a valid zoned datetime."
                    );
                }
            });

            test("{ format, requireZoneSuffix: true } rejects an empty bracket '[]'", async () =>
            {
                // The `ZONE_BRACKET_SUFFIX` regex requires at least one
                // non-`]` character inside the brackets. An empty
                // bracket fails the shape check and is rejected.
                const schema = v.schema({
                    when: v.zonedDateTime({
                        format: "yyyy-MM-dd HH:mm:ss",
                        requireZoneSuffix: true,
                    }).required(),
                });

                const result = await schema.validateWithoutThrow({
                    when: "2026-06-15 10:00:00[]",
                });

                expect(result.success).toBe(false);
            });

            test("{ format } rejects a syntactically-valid bracket that names a bogus zone", async () =>
            {
                // The bracket passes the shape regex but `[Bogus/Zone]`
                // is not a recognised IANA name. `parseWithFormat`
                // routes through `ZonedDateTime.assertValidZone` which
                // throws `InvalidZoneError`; the field catches and
                // returns null, surfacing a generic type error to
                // the user.
                const schema = v.schema({
                    when: v.zonedDateTime({
                        format: "yyyy-MM-dd HH:mm:ss",
                        requireZoneSuffix: true,
                    }).required(),
                });

                const result = await schema.validateWithoutThrow({
                    when: "2026-06-15 10:00:00[Bogus/Zone]",
                });

                expect(result.success).toBe(false);
            });

            test("{ format } rejects a bracket with non-canonical IANA case ('[europe/london]')", async () =>
            {
                // Consistency with the framework-wide canonical-IANA
                // rule: lowercase forms are not acceptable as
                // `IanaTimeZone` values. The bracket-zone path inherits
                // that contract via `ZonedDateTime.assertValidZone`.
                const schema = v.schema({
                    when: v.zonedDateTime({
                        format: "yyyy-MM-dd HH:mm:ss",
                        requireZoneSuffix: true,
                    }).required(),
                });

                const result = await schema.validateWithoutThrow({
                    when: "2026-06-15 10:00:00[europe/london]",
                });

                expect(result.success).toBe(false);
            });

            test("{ format, requireZoneSuffix: true } rejects input whose wall-clock part fails the format parse", async () =>
            {
                // A valid bracket isn't enough — the wall-clock prefix
                // still has to match the supplied format. Pinning this
                // case guards against a regression where the bracket
                // extraction succeeded but the format-parse failure
                // was somehow swallowed.
                const schema = v.schema({
                    when: v.zonedDateTime({
                        format: "yyyy-MM-dd HH:mm:ss",
                        requireZoneSuffix: true,
                    }).required(),
                });

                const result = await schema.validateWithoutThrow({
                    when: "garbage-wall-clock[Europe/London]",
                });

                expect(result.success).toBe(false);
            });

            test("{ format, requireZoneSuffix: true } rejects non-string inputs", async () =>
            {
                // Numbers, plain objects, etc. cannot satisfy a string
                // shape constraint — they fall through to the bottom
                // of `coerceInput` and produce a type error.
                const schema = v.schema({
                    when: v.zonedDateTime({
                        format: "yyyy-MM-dd HH:mm:ss",
                        requireZoneSuffix: true,
                    }).required(),
                });

                const result = await schema.validateWithoutThrow({ when: 1234567890 });

                expect(result.success).toBe(false);
            });

            test("{ format, requireZoneSuffix: true } rejects bracket at a non-suffix position", async () =>
            {
                // The regex anchors to end-of-string, so a bracket in
                // the middle of the input is not the suffix and is
                // not honoured. This catches inputs like
                // "2026-06-15[Europe/London] 10:00:00" — a developer
                // typo where the bracket landed in the wrong place.
                const schema = v.schema({
                    when: v.zonedDateTime({
                        format: "yyyy-MM-dd HH:mm:ss",
                        requireZoneSuffix: true,
                    }).required(),
                });

                const result = await schema.validateWithoutThrow({
                    when: "2026-06-15[Europe/London] 10:00:00",
                });

                expect(result.success).toBe(false);
            });
        });

        describe("ISO-path behaviour preserved — regression guard for the original (non-bug) branch", () =>
        {
            test("no-format + requireZoneSuffix: true accepts an ISO input with a bracket", async () =>
            {
                const schema = v.schema({
                    when: v.zonedDateTime({ requireZoneSuffix: true }).required(),
                });

                const result = await schema.validateWithoutThrow({
                    when: "2026-06-15T10:00:00+01:00[Europe/London]",
                });

                expect(result.success).toBe(true);
                if (result.success)
                {
                    expect(result.data.when.zone).toBe(LONDON);
                }
            });

            test("no-format + requireZoneSuffix: true rejects an ISO input without a bracket", async () =>
            {
                const schema = v.schema({
                    when: v.zonedDateTime({ requireZoneSuffix: true }).required(),
                });

                const result = await schema.validateWithoutThrow({
                    when: "2026-06-15T10:00:00+01:00",
                });

                expect(result.success).toBe(false);
            });

            test("no-format + no-requireZoneSuffix accepts both shapes (existing default)", async () =>
            {
                const schema = v.schema({ when: v.zonedDateTime().required() });

                const withBracket = await schema.validateWithoutThrow({
                    when: "2026-06-15T10:00:00+01:00[Europe/London]",
                });
                const withoutBracket = await schema.validateWithoutThrow({
                    when: "2026-06-15T10:00:00+01:00",
                });

                expect(withBracket.success).toBe(true);
                expect(withoutBracket.success).toBe(true);
            });
        });
    });
});
