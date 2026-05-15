import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { Duration, Instant, LocalDate, LocalDateTime, LocalTime, ZonedDateTime } from "voltis/datetime";
import { InvalidFormatError } from "@voltis/modules/DateTime/Errors/InvalidFormatError";
import {
    clearGlobalConfigState,
    installTestConfigRepository,
} from "@voltis/modules/Testing/Internal/Config/ConfigTestHelpers";
import { v } from "@voltis/modules/Validation/Helpers/v";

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

        describe("ISO-path precision enforcement is preserved (regression guard for the non-bug path)", () =>
        {
            // Belt-and-braces: the existing ISO-path precision check
            // was the fallback the bug was hiding. These tests pin
            // that the ISO path STILL rejects fractional seconds when
            // `precision: 'seconds'` — refactoring the format path
            // must not break the original ISO behaviour.

            test("v.instant({ precision: 'seconds' }) rejects ISO input with fractional seconds", async () =>
            {
                const schema = v.schema({
                    when: v.instant({ precision: "seconds" }).required(),
                });

                const result = await schema.validateWithoutThrow({ when: "2026-06-15T10:00:00.123Z" });

                expect(result.success).toBe(false);
            });

            test("v.localTime({ precision: 'seconds' }) rejects ISO input with fractional seconds", async () =>
            {
                const schema = v.schema({
                    when: v.localTime({ precision: "seconds" }).required(),
                });

                const result = await schema.validateWithoutThrow({ when: "10:30:00.500" });

                expect(result.success).toBe(false);
            });

            test("v.localDateTime({ precision: 'seconds' }) rejects ISO input with fractional seconds", async () =>
            {
                const schema = v.schema({
                    when: v.localDateTime({ precision: "seconds" }).required(),
                });

                const result = await schema.validateWithoutThrow({ when: "2026-06-15T10:30:00.500" });

                expect(result.success).toBe(false);
            });
        });
    });
});
