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
                // The headline bug-fix case: both options combined,
                // input has the required bracket, parse succeeds.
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
                    expect(result.data.when.zone).toBe("Europe/London");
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
                    expect(zoned.zone).toBe("Europe/London");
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
                    expect(result.data.when.zone).toBe("America/New_York");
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
                    expect(result.data.when.zone).toBe("UTC");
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
            test("{ format, requireZoneSuffix: true } REJECTS input without a bracket suffix — the headline regression", async () =>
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
                    expect(result.data.when.zone).toBe("Europe/London");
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
