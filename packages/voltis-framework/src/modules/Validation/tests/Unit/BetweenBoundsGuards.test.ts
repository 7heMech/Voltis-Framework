import { describe, expect, test } from "bun:test";

import { BetweenLengthArrayRule } from "@voltis/modules/Validation/Rules/ArrayRules";
import { BetweenDatesRule } from "@voltis/modules/Validation/Rules/DateRules";
import { BetweenValueRule } from "@voltis/modules/Validation/Rules/NumberRules";
import { FieldReference } from "@voltis/modules/Validation/Refs/FieldReference";
import { v } from "@voltis/modules/Validation/Helpers/v";

describe("Between* rules — construction-time inverted-bounds guard", () => {
    // Regression: every `Between*` rule (`BetweenValueRule`,
    // `BetweenLengthArrayRule`, `BetweenDatesRule`) used to accept an
    // inverted range silently — `low > high` would store the bounds
    // as-is, and the rule's runtime check (`value >= low && value <= high`)
    // would fail for every conceivable input. Schemas declared with
    // `v.number().between(10, 1)` would compile, build, and only fail at
    // request time with a generic out-of-range message far from the
    // actual mistake. The fix throws at the rule's constructor — i.e.
    // when the schema is built (typically at module import time) — so
    // the misconfiguration surfaces immediately and with a message that
    // names the bad bounds.
    //
    // Rules taking `FieldReference` bounds intentionally only check
    // literal numbers / Date instances. Ref values aren't known until
    // validation time, and a deferred inversion can legitimately depend
    // on user input (e.g. `between(v.ref('low'), v.ref('high'))`). The
    // runtime comparison handles that case.

    describe("BetweenValueRule (NumberRules)", () => {
        test("throws at construction time when both bounds are literal numbers and low > high", () => {
            expect(() => new BetweenValueRule(10, 1)).toThrow(
                /BetweenValueRule received an inverted range: low \(10\) must not exceed high \(1\)/
            );
        });

        test("accepts equal bounds (low === high) — a single-value range is legal", () => {
            // Edge case: `between(5, 5)` means "must equal exactly 5".
            // That's a legitimate (if unusual) constraint, not an
            // inversion.
            expect(() => new BetweenValueRule(5, 5)).not.toThrow();
        });

        test("accepts ordinary bounds where low < high", () => {
            expect(() => new BetweenValueRule(1, 10)).not.toThrow();
        });

        test("does not check when either bound is a FieldReference (deferred to runtime)", () => {
            // Refs resolve at validation time against the root data, so
            // their effective values are unknown at construction. We
            // can't (and shouldn't) check inversion here.
            expect(() => new BetweenValueRule(new FieldReference<number>("max"), 1)).not.toThrow();
            expect(() => new BetweenValueRule(10, new FieldReference<number>("max"))).not.toThrow();
            expect(() => new BetweenValueRule(new FieldReference<number>("low"), new FieldReference<number>("high"))).not.toThrow();
        });

        test("the chain method `v.number().between(low, high)` surfaces the throw at schema build time", async () => {
            // End-to-end: the throw at construction time must propagate
            // through the chain method so the user sees it the moment
            // they declare the schema, not later when a request lands.
            expect(() => v.schema({ age: v.number().between(120, 18) })).toThrow(
                /BetweenValueRule received an inverted range/
            );
        });
    });

    describe("BetweenLengthArrayRule (ArrayRules)", () => {
        test("throws at construction time when low > high", () => {
            // ArrayLength bounds are always plain numbers (no refs), so
            // the guard is unconditional.
            expect(() => new BetweenLengthArrayRule(10, 1)).toThrow(
                /BetweenLengthArrayRule received an inverted range: low \(10\) must not exceed high \(1\)/
            );
        });

        test("accepts equal bounds (low === high) — a fixed-length array constraint", () => {
            // `between(3, 3)` is equivalent to `size(3)`. Allowed.
            expect(() => new BetweenLengthArrayRule(3, 3)).not.toThrow();
        });

        test("accepts ordinary bounds where low < high", () => {
            expect(() => new BetweenLengthArrayRule(1, 10)).not.toThrow();
        });

        test("the chain method `v.array(...).between(low, high)` surfaces the throw at schema build time", () => {
            expect(() => v.schema({ tags: v.array(v.string().required()).between(10, 1) })).toThrow(
                /BetweenLengthArrayRule received an inverted range/
            );
        });
    });

    describe("BetweenDatesRule (DateRules)", () => {
        test("throws at construction time when both bounds are Date instances and low > high", () => {
            const earlier = new Date("2024-01-01T00:00:00Z");
            const later = new Date("2024-12-31T00:00:00Z");

            expect(() => new BetweenDatesRule(later, earlier)).toThrow(
                /BetweenDatesRule received an inverted range/
            );
        });

        test("the thrown message includes both ISO-formatted bounds for diagnosability", () => {
            // The schema author needs to see which two dates were
            // inverted to fix the mistake. ISO formatting is
            // unambiguous across timezones.
            const earlier = new Date("2024-01-01T00:00:00Z");
            const later = new Date("2024-12-31T00:00:00Z");

            expect(() => new BetweenDatesRule(later, earlier)).toThrow(
                /2024-12-31T00:00:00\.000Z.*2024-01-01T00:00:00\.000Z/
            );
        });

        test("accepts equal Date bounds — a single-instant range is legal", () => {
            const instant = new Date("2024-06-15T12:00:00Z");

            expect(() => new BetweenDatesRule(instant, instant)).not.toThrow();
        });

        test("accepts ordinary bounds where low < high", () => {
            const earlier = new Date("2024-01-01T00:00:00Z");
            const later = new Date("2024-12-31T00:00:00Z");

            expect(() => new BetweenDatesRule(earlier, later)).not.toThrow();
        });

        test("does not check when either bound is a string (deferred to runtime parsing)", () => {
            // String bounds are parsed by DateTimeAdapter at runtime —
            // parsing could fail, the parse result could surprise (e.g.
            // when the parser's strictness contract changes), and the
            // resulting Dates may include timezone-driven nuance. We
            // skip the literal check rather than half-validating; the
            // runtime comparison will surface a problem if there is one.
            expect(() => new BetweenDatesRule("2024-12-31", "2024-01-01")).not.toThrow();
        });

        test("does not check when either bound is a FieldReference (deferred to runtime)", () => {
            expect(() => new BetweenDatesRule(
                new FieldReference<Date>("startsAt"),
                new Date("2024-01-01T00:00:00Z")
            )).not.toThrow();
        });

        test("the chain method `v.date().between(low, high)` surfaces the throw at schema build time", () => {
            const earlier = new Date("2024-01-01T00:00:00Z");
            const later = new Date("2024-12-31T00:00:00Z");

            expect(() => v.schema({ when: v.date().between(later, earlier) })).toThrow(
                /BetweenDatesRule received an inverted range/
            );
        });
    });
});
