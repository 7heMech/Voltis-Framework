import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { LocalDate, Weekday } from "voltis/datetime";
import { InvalidIsoStringError } from "#voltis/modules/DateTime/Errors/InvalidIsoStringError";
import {
    clearGlobalConfigState,
    installTestConfigRepository,
} from "#voltis/modules/Testing/Internal/Config/ConfigTestHelpers";

describe("LocalDate.tryParse — field range validation (defence-in-depth)", () =>
{
    // Regression: `LocalDate.tryParse` previously called the private
    // constructor directly, bypassing `LocalDate.of`'s `assertInRange`.
    // `IsoParser.parseLocalDate` does calendar-validate today, so the
    // bug wasn't observable from the outside — but the path was a
    // latent regression risk: if the parser ever dropped a check, the
    // constructor would silently accept out-of-range values. This
    // block pins the contract: out-of-range fields must always surface
    // as `Result.error`, never reach the constructed instance.

    test("rejects month 13 — returns Result.error, never a corrupt instance", () =>
    {
        const result = LocalDate.tryParse("2024-13-01");

        expect(result.isError()).toBe(true);
        if (result.isError())
        {
            expect(result.error).toBeInstanceOf(InvalidIsoStringError);
        }
    });

    test("rejects calendar-invalid date (Feb 30)", () =>
    {
        const result = LocalDate.tryParse("2024-02-30");

        expect(result.isError()).toBe(true);
    });

    test("rejects calendar-invalid date in a non-leap year (Feb 29, 2023)", () =>
    {
        const result = LocalDate.tryParse("2023-02-29");

        expect(result.isError()).toBe(true);
    });

    test("accepts the valid leap-year boundary (Feb 29, 2024)", () =>
    {
        const result = LocalDate.tryParse("2024-02-29");

        expect(result.isOk()).toBe(true);
        if (result.isOk())
        {
            expect(result.value.year).toBe(2024);
            expect(result.value.month).toBe(2);
            expect(result.value.day).toBe(29);
        }
    });

    test("accepts 0001-01-01, the first four-digit year (the range's own ends are pinned in LocalDateRange)", () =>
    {
        const result = LocalDate.tryParse("0001-01-01");

        expect(result.isOk()).toBe(true);
    });

    test("does not let RangeError escape — `.isOk()` is always safe to call", () =>
    {
        expect(() =>
        {
            const result = LocalDate.tryParse("9999-99-99");
            result.isOk();
        }).not.toThrow();
    });
});

describe("LocalDate.parse — throwing variant", () =>
{
    test("throws InvalidIsoStringError on out-of-range fields", () =>
    {
        expect(() => LocalDate.parse("2024-13-01")).toThrow(InvalidIsoStringError);
    });

    test("still parses a valid ISO date successfully", () =>
    {
        const date = LocalDate.parse("2024-05-09");

        expect(date.year).toBe(2024);
        expect(date.month).toBe(5);
        expect(date.day).toBe(9);
    });
});

describe("LocalDate.startOfWeek / endOfWeek — reads `config('datetime.weekStart')`", () =>
{
    // Regression: `startOfWeek()` previously had a hardcoded
    // `Weekday.Monday` fallback when the `weekStart` option was
    // omitted. That made the config key `datetime.weekStart` dead —
    // changing it in `config/datetime.ts` had no effect. The fix
    // routes the omitted-option path through `resolveWeekStart()`,
    // which reads `config('datetime.weekStart')` via the standard
    // `getOrFail` accessor.
    //
    // The boot-time validation in `DateTimeFrameworkModule.boot()`
    // guarantees this key is set in any properly-configured Voltis
    // app, so the runtime `getOrFail` will not throw under normal
    // operation — the tests below install the config explicitly so
    // the assertion is deterministic.

    describe("with monday week-start configured (ISO 8601 default)", () =>
    {
        beforeAll(() =>
        {
            const repository = installTestConfigRepository();
            repository.set("datetime.weekStart", Weekday.Monday);
        });

        afterAll(() =>
        {
            clearGlobalConfigState();
        });

        test("Wednesday 2026-06-10 → startOfWeek lands on Monday 2026-06-08", () =>
        {
            const wednesday = LocalDate.parse("2026-06-10");

            const result = wednesday.startOfWeek();

            expect(result.toIso()).toBe("2026-06-08");
        });

        test("Monday itself round-trips — startOfWeek is idempotent on the week-start day", () =>
        {
            const monday = LocalDate.parse("2026-06-08");

            const result = monday.startOfWeek();

            expect(result.toIso()).toBe("2026-06-08");
        });

        test("Sunday 2026-06-14 → startOfWeek lands on the *preceding* Monday 2026-06-08", () =>
        {
            // ISO 8601 weeks: Sunday is the last day, not the first.
            // A regression that swapped the modular arithmetic would
            // either roll forward (illegal — startOfWeek must never
            // move forward) or land on the wrong Monday.
            const sunday = LocalDate.parse("2026-06-14");

            const result = sunday.startOfWeek();

            expect(result.toIso()).toBe("2026-06-08");
        });

        test("endOfWeek on the same Wednesday → Sunday 2026-06-14 (6 days after the resolved start)", () =>
        {
            const wednesday = LocalDate.parse("2026-06-10");

            const result = wednesday.endOfWeek();

            expect(result.toIso()).toBe("2026-06-14");
        });
    });

    describe("with sunday week-start configured (US-style calendars)", () =>
    {
        beforeAll(() =>
        {
            const repository = installTestConfigRepository();
            repository.set("datetime.weekStart", Weekday.Sunday);
        });

        afterAll(() =>
        {
            clearGlobalConfigState();
        });

        test("Wednesday 2026-06-10 → startOfWeek lands on Sunday 2026-06-07 (NOT Monday)", () =>
        {
            // The whole point of wiring up the config: a different
            // `weekStart` value must produce a different result for
            // the same input. If `startOfWeek()` still hardcoded
            // Monday, this would land on 2026-06-08.
            const wednesday = LocalDate.parse("2026-06-10");

            const result = wednesday.startOfWeek();

            expect(result.toIso()).toBe("2026-06-07");
        });

        test("endOfWeek on Wednesday → Saturday 2026-06-13 (Saturday is the last day under sunday-start)", () =>
        {
            const wednesday = LocalDate.parse("2026-06-10");

            const result = wednesday.endOfWeek();

            expect(result.toIso()).toBe("2026-06-13");
        });
    });

    describe("per-call `{ weekStart }` override beats the config value", () =>
    {
        // The public API allows ad-hoc overrides without changing
        // config. The override must take precedence over the
        // config-driven default — otherwise the option would be
        // useless once the framework module booted.
        beforeAll(() =>
        {
            const repository = installTestConfigRepository();
            repository.set("datetime.weekStart", Weekday.Monday);
        });

        afterAll(() =>
        {
            clearGlobalConfigState();
        });

        test("`{ weekStart: 'sunday' }` overrides the configured 'monday'", () =>
        {
            const wednesday = LocalDate.parse("2026-06-10");

            const result = wednesday.startOfWeek({ weekStart: Weekday.Sunday });

            expect(result.toIso()).toBe("2026-06-07");
        });

        test("`{ weekStart: 'wednesday' }` works as a non-canonical override too", () =>
        {
            // The option accepts any `Weekday` value, not just
            // Monday/Sunday — this is useful for fiscal-week or
            // ad-hoc reporting code.
            const wednesday = LocalDate.parse("2026-06-10");

            const result = wednesday.startOfWeek({ weekStart: Weekday.Wednesday });

            expect(result.toIso()).toBe("2026-06-10");
        });

        test("the override does not bleed into endOfWeek when omitted on that call", () =>
        {
            // `endOfWeek` delegates to `startOfWeek` and reads the
            // *same* options object. Per-call isolation must hold:
            // an override on one call doesn't leak into a separate
            // call.
            const wednesday = LocalDate.parse("2026-06-10");

            const overriddenStart = wednesday.startOfWeek({ weekStart: Weekday.Sunday });
            const defaultEnd = wednesday.endOfWeek();

            expect(overriddenStart.toIso()).toBe("2026-06-07");
            // default endOfWeek uses the configured 'monday', so
            // Sunday 2026-06-14, not Saturday 2026-06-13.
            expect(defaultEnd.toIso()).toBe("2026-06-14");
        });
    });
});
