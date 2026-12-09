import { describe, expect, test } from "bun:test";

import { Instant, LocalDate } from "voltis/datetime";
import {
    DurationField,
    InstantField,
    LocalDateField,
    LocalDateTimeField,
    LocalTimeField,
    NumberField,
    StringField,
    v,
    ZonedDateTimeField,
} from "voltis/validation";
import type {
    DateTimeBetweenOptions,
    DateTimeComparand,
    DurationFieldOptions,
    ExistsRuleOptions,
    InstantFieldOptions,
    LocalDateFieldOptions,
    LocalDateTimeFieldOptions,
    LocalTimeFieldOptions,
    StringFieldOptions,
    UniqueRuleOptions,
    ZonedDateTimeFieldOptions,
} from "voltis/validation";

import { accounts, teams } from "@voltis/modules/Testing/Internal/Database/ValidationRuleTestSchema";

describe("Public API — datetime field option types are exported from voltis/validation", () =>
{
    // Regression: the option types for the six datetime/duration field
    // validators (InstantFieldOptions, LocalDateFieldOptions,
    // LocalDateTimeFieldOptions, LocalTimeFieldOptions,
    // ZonedDateTimeFieldOptions, DurationFieldOptions) were defined and
    // exported from their respective `Fields/*.ts` files but NOT
    // re-exported from `Validation/main.ts`. That meant userland code
    // building typed helpers around these validators —
    //
    //   function buildInstantField(options: InstantFieldOptions): InstantField {
    //       return v.instant(options);
    //   }
    //
    // — had no public import path. The architecture explicitly forbids
    // deep imports into `@voltis/modules/Validation/Fields/*`, so the
    // type was effectively unreachable. The precedent for option-type
    // exports is already set by `EmailOptions` and `DeepEqualOptions`.
    //
    // The fix re-exports all six option types from the public barrel.
    // This file is the *userland-shaped* test of the contract: it
    // imports the types via the `voltis/validation` entry point (the
    // only path userland is allowed to use), declares helper functions
    // whose signatures depend on each option type, and exercises each
    // helper at runtime. If any export is missing the test FILE FAILS
    // TO COMPILE — `bunx tsc --noEmit` would error before bun ever
    // runs the test. The runtime assertions are belt-and-braces.
    //
    // The deliberate import-from-public-barrel style (rather than the
    // usual `@voltis/modules/...` deep-import shortcut other tests
    // use) is what makes this test meaningful — it pins the *public
    // API surface*, not the implementation.

    test("InstantFieldOptions is usable in a userland helper signature", () =>
    {
        function buildInstantField(options: InstantFieldOptions): InstantField
        {
            return v.instant(options);
        }

        const field = buildInstantField({ precision: "seconds" });

        expect(field).toBeInstanceOf(InstantField);
    });

    test("LocalDateFieldOptions is usable in a userland helper signature", () =>
    {
        function buildLocalDateField(options: LocalDateFieldOptions): LocalDateField
        {
            return v.localDate(options);
        }

        const field = buildLocalDateField({ format: "dd/MM/yyyy" });

        expect(field).toBeInstanceOf(LocalDateField);
    });

    test("LocalTimeFieldOptions is usable in a userland helper signature", () =>
    {
        function buildLocalTimeField(options: LocalTimeFieldOptions): LocalTimeField
        {
            return v.localTime(options);
        }

        const field = buildLocalTimeField({ precision: "milliseconds" });

        expect(field).toBeInstanceOf(LocalTimeField);
    });

    test("LocalDateTimeFieldOptions is usable in a userland helper signature", () =>
    {
        function buildLocalDateTimeField(options: LocalDateTimeFieldOptions): LocalDateTimeField
        {
            return v.localDateTime(options);
        }

        const field = buildLocalDateTimeField({ precision: "seconds" });

        expect(field).toBeInstanceOf(LocalDateTimeField);
    });

    test("ZonedDateTimeFieldOptions is usable in a userland helper signature", () =>
    {
        function buildZonedDateTimeField(options: ZonedDateTimeFieldOptions): ZonedDateTimeField
        {
            return v.zonedDateTime(options);
        }

        const field = buildZonedDateTimeField({ requireZoneSuffix: true });

        expect(field).toBeInstanceOf(ZonedDateTimeField);
    });

    test("DurationFieldOptions is usable in a userland helper signature", () =>
    {
        function buildDurationField(options: DurationFieldOptions): DurationField
        {
            return v.duration(options);
        }

        const field = buildDurationField({ allowCalendarUnits: false });

        expect(field).toBeInstanceOf(DurationField);
    });

    test("StringFieldOptions is usable in a userland helper signature", () =>
    {
        function buildStringField(options: StringFieldOptions): StringField
        {
            return v.string(options);
        }

        const field = buildStringField({ maxBytes: 1_024 });

        expect(field).toBeInstanceOf(StringField);
    });

    test("option types compose into a polymorphic helper across multiple datetime validators", () =>
    {
        // The motivating use case: userland code that wants to
        // share a single typed helper across several datetime
        // validators. Without these exports the helper couldn't
        // be typed at all. This test proves the composability
        // the public API now affords.
        type AnyPrecisionOptions = InstantFieldOptions | LocalTimeFieldOptions | LocalDateTimeFieldOptions;

        function describePrecision(options: AnyPrecisionOptions): "seconds" | "milliseconds" | "default"
        {
            return options.precision ?? "default";
        }

        expect(describePrecision({ precision: "seconds" })).toBe("seconds");
        expect(describePrecision({})).toBe("default");
    });

    test("the v.instant builder honours an option object typed via the public InstantFieldOptions", async () =>
    {
        // Round-trip: declare options via the public type, use them
        // to build a field via the public builder, exercise the
        // field at runtime. If any link in the public chain were
        // broken, this would fail to compile or to validate.
        const options: InstantFieldOptions = { precision: "seconds" };
        const schema = v.schema({ when: v.instant(options).required() });

        const result = await schema.validateWithoutThrow({ when: "2026-06-15T10:00:00Z" });

        expect(result.success).toBe(true);
        if (result.success)
        {
            expect(result.data.when).toBeInstanceOf(Instant);
        }
    });
});

describe("Public API — datetime comparand types are exported from voltis/validation", () =>
{
    // `DateTimeComparand<T>` is the parameter type of every bound on
    // `.after()` / `.before()` / `.afterOrEqual()` / `.beforeOrEqual()`
    // / `.between()` across all six datetime fields.
    // `DateTimeBetweenOptions` is the third parameter of `.between()`.
    // Both appear in public method signatures, so userland helpers
    // that wrap those calls need them in scope —
    //
    //   function ensureAfterMidnight(bound: DateTimeComparand<LocalDate>) { ... }
    //   function defaultInterval(): DateTimeBetweenOptions { return { inclusive: false }; }
    //
    // — and the only sanctioned import path is `voltis/validation`.
    // The siblings `DateTimeComparer<T>` and `DateTimeParser<T>` in the
    // same `Validation/Types/` directory describe the function shapes
    // the framework passes between field classes and comparison rules
    // internally; they are NOT part of the public API and must stay
    // unexported. This block pins the public/internal split — if the
    // two public types ever stop being exported from the barrel, the
    // import at the top of this file fails to compile and the whole
    // test file dies before bun runs anything.

    test("DateTimeComparand<LocalDate> is usable in a userland helper signature", () =>
    {
        function buildAfterRule(bound: DateTimeComparand<LocalDate>): LocalDateField
        {
            return v.localDate().required().after(bound);
        }

        // All three shapes the union admits: an instance, an ISO
        // string parsed by the field's parser, and a FieldReference
        // resolved at runtime. The helper accepting each without a
        // cast proves the public type carries the full shape.
        expect(buildAfterRule(LocalDate.of(2024, 6, 15))).toBeInstanceOf(LocalDateField);
        expect(buildAfterRule("2024-06-15")).toBeInstanceOf(LocalDateField);
        expect(buildAfterRule(v.ref("startsAt"))).toBeInstanceOf(LocalDateField);
    });

    test("DateTimeBetweenOptions is usable in a userland helper signature", () =>
    {
        function defaultIntervalOptions(): DateTimeBetweenOptions
        {
            return { inclusive: false };
        }

        const field = v.localDate().required().between(
            LocalDate.of(2024, 1, 1),
            LocalDate.of(2024, 12, 31),
            defaultIntervalOptions()
        );

        expect(field).toBeInstanceOf(LocalDateField);
    });

    test("DateTimeComparand round-trips through a real .after() comparison at runtime", async () =>
    {
        // Belt-and-braces — if the public type ever drifted from the
        // method signature (e.g. a method tightened its parameter
        // type), this round-trip would catch the divergence at
        // compile time. Pinning runtime behaviour too keeps the
        // assertion meaningful, not just structural.
        const bound: DateTimeComparand<LocalDate> = LocalDate.of(2024, 6, 15);
        const schema = v.schema({ when: v.localDate().required().after(bound) });

        const passing = await schema.validateWithoutThrow({ when: "2024-06-16" });
        const failing = await schema.validateWithoutThrow({ when: "2024-06-15" });

        expect(passing.success).toBe(true);
        expect(failing.success).toBe(false);
    });
});

describe("Public API — database rule option types are exported from voltis/validation", () =>
{
    // `.unique(column, options)` and `.exists(column, options)` take
    // these as their second parameter, so userland helpers that build
    // the options once — a soft-delete scope shared by several forms,
    // the ignore of the row being edited — need them in scope from the
    // one sanctioned import path. Their generic is the checked table's
    // alias: the options are typed against that table, which is what
    // lets the compiler refuse a `where` over another table.
    //
    // Building the chain queries nothing, so no database is needed here.

    test("UniqueRuleOptions is usable in a userland helper signature, for both options", () =>
    {
        function uniqueAccountEmail(options: UniqueRuleOptions<"accounts">): StringField
        {
            return v.string().unique(accounts.email, options);
        }

        function liveAccountsExcept(accountId: number): UniqueRuleOptions<"accounts">
        {
            return { ignore: accountId, where: accounts.deletedAt.isNull() };
        }

        expect(uniqueAccountEmail({})).toBeInstanceOf(StringField);
        expect(uniqueAccountEmail(liveAccountsExcept(42))).toBeInstanceOf(StringField);
    });

    test("ExistsRuleOptions is usable in a userland helper signature", () =>
    {
        function activeTeamOptions(): ExistsRuleOptions<"teams">
        {
            return { where: teams.archivedAt.isNull() };
        }

        const field: NumberField = v.number().exists(teams.id, activeTeamOptions());

        expect(field).toBeInstanceOf(NumberField);
    });
});
