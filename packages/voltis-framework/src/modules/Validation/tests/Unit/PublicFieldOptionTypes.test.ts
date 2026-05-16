import { describe, expect, test } from "bun:test";

import { Instant } from "voltis/datetime";
import {
    DurationField,
    InstantField,
    LocalDateField,
    LocalDateTimeField,
    LocalTimeField,
    v,
    ZonedDateTimeField,
} from "voltis/validation";
import type {
    DurationFieldOptions,
    InstantFieldOptions,
    LocalDateFieldOptions,
    LocalDateTimeFieldOptions,
    LocalTimeFieldOptions,
    ZonedDateTimeFieldOptions,
} from "voltis/validation";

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

    test("option types compose into a polymorphic helper across multiple datetime validators", () =>
    {
        // The reviewer's headline use case: userland code that
        // wants to share a single typed helper across several
        // datetime validators. Without these exports the helper
        // couldn't be typed at all. This test proves the
        // composability the public API now affords.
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
