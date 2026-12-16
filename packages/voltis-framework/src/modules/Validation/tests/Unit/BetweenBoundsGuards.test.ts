import { describe, expect, test } from "bun:test";

import { Duration, Instant, LocalDate } from "voltis/datetime";
import { BetweenLengthArrayRule } from "#voltis/modules/Validation/Rules/ArrayRules";
import {
    BetweenValueRule,
    GreaterThanOrEqualRule,
    GreaterThanRule,
    LessThanOrEqualRule,
    LessThanRule,
    MaxValueRule,
    MinValueRule,
} from "#voltis/modules/Validation/Rules/NumberRules";
import { FieldReference } from "#voltis/modules/Validation/Refs/FieldReference";
import { v } from "#voltis/modules/Validation/Helpers/v";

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

        describe("non-finite literal bounds (NaN, ±Infinity)", () => {
            // Companion guard to the inversion check. The inversion
            // check on its own doesn't fire for NaN bounds (every
            // IEEE 754 comparison with NaN returns false, so
            // `low > high` is false too), and the resulting rule
            // silently misconfigures: `value < NaN || value > 10`
            // accepts every value ≤ 10 even though the schema was
            // meant to express a range with NaN as its lower bound.
            // The construction-time guard catches this before any
            // request lands.

            test("throws when low is NaN", () => {
                expect(() => new BetweenValueRule(NaN, 10)).toThrow(
                    /BetweenValueRule received an invalid low bound \(NaN\)/
                );
            });

            test("throws when high is NaN", () => {
                expect(() => new BetweenValueRule(1, NaN)).toThrow(
                    /BetweenValueRule received an invalid high bound \(NaN\)/
                );
            });

            test("throws when low is Infinity", () => {
                expect(() => new BetweenValueRule(Infinity, 10)).toThrow(
                    /BetweenValueRule received an invalid low bound \(Infinity\)/
                );
            });

            test("throws when high is Infinity", () => {
                expect(() => new BetweenValueRule(1, Infinity)).toThrow(
                    /BetweenValueRule received an invalid high bound \(Infinity\)/
                );
            });

            test("throws when low is -Infinity", () => {
                expect(() => new BetweenValueRule(-Infinity, 10)).toThrow(
                    /BetweenValueRule received an invalid low bound \(-Infinity\)/
                );
            });

            test("throws when high is -Infinity", () => {
                expect(() => new BetweenValueRule(1, -Infinity)).toThrow(
                    /BetweenValueRule received an invalid high bound \(-Infinity\)/
                );
            });

            test("the non-finite check runs BEFORE the inversion check", () => {
                // If the inversion check ran first, `low > high` with
                // NaN involved would silently return false and the
                // rule would build cleanly — the symptom the whole
                // guard exists to prevent. Pin the ordering by
                // passing NaN as a bound that ALSO happens to look
                // inverted (it doesn't really, since `NaN > 100` is
                // false, but the NaN message should win regardless).
                expect(() => new BetweenValueRule(NaN, 1)).toThrow(
                    /invalid low bound \(NaN\)/
                );
            });

            test("does not check non-finiteness for FieldReference bounds (deferred to runtime)", () => {
                // Refs don't carry a numeric value at construction —
                // the bound is resolved against rootData at validation
                // time. The runtime path's "Cannot compare to :max
                // because it is not provided" branch handles the
                // missing-ref case; if the resolved value is somehow
                // NaN at runtime, the rule's comparison silently
                // passes (same as for literal NaN pre-fix) but that's
                // a runtime concern, not a construction-time one.
                expect(() => new BetweenValueRule(new FieldReference<number>("min"), 10)).not.toThrow();
                expect(() => new BetweenValueRule(1, new FieldReference<number>("max"))).not.toThrow();
            });

            test("the chain method `v.number().between(NaN, _)` surfaces the throw at schema build time", () => {
                expect(() => v.schema({ age: v.number().between(NaN, 100) })).toThrow(
                    /BetweenValueRule received an invalid low bound \(NaN\)/
                );
            });
        });
    });

    describe("MinValueRule / MaxValueRule — non-finite literal bound guard", () => {
        // Single-bound siblings of BetweenValueRule's NaN/Infinity
        // problem. A `MinValueRule(NaN)` accepts every value
        // (`value < NaN` is always false), a `MaxValueRule(NaN)`
        // does the same, and Infinity bounds reject everything
        // finite — all silent misconfigurations. The construction-
        // time guard catches them so the schema author sees the
        // mistake the moment they declare it.

        describe("MinValueRule", () => {
            test("throws when the bound is NaN", () => {
                expect(() => new MinValueRule(NaN)).toThrow(
                    /MinValueRule received an invalid minimum bound \(NaN\)/
                );
            });

            test("throws when the bound is Infinity", () => {
                expect(() => new MinValueRule(Infinity)).toThrow(
                    /MinValueRule received an invalid minimum bound \(Infinity\)/
                );
            });

            test("throws when the bound is -Infinity", () => {
                expect(() => new MinValueRule(-Infinity)).toThrow(
                    /MinValueRule received an invalid minimum bound \(-Infinity\)/
                );
            });

            test("accepts finite numeric bounds (including 0 and negatives)", () => {
                expect(() => new MinValueRule(0)).not.toThrow();
                expect(() => new MinValueRule(-100)).not.toThrow();
                expect(() => new MinValueRule(Number.MIN_SAFE_INTEGER)).not.toThrow();
                expect(() => new MinValueRule(Number.MAX_SAFE_INTEGER)).not.toThrow();
            });

            test("does not check non-finiteness for FieldReference bounds (deferred to runtime)", () => {
                expect(() => new MinValueRule(new FieldReference<number>("min"))).not.toThrow();
            });

            test("the chain method `v.number().min(NaN)` surfaces the throw at schema build time", () => {
                expect(() => v.schema({ age: v.number().min(NaN) })).toThrow(
                    /MinValueRule received an invalid minimum bound \(NaN\)/
                );
            });
        });

        describe("MaxValueRule", () => {
            test("throws when the bound is NaN", () => {
                expect(() => new MaxValueRule(NaN)).toThrow(
                    /MaxValueRule received an invalid maximum bound \(NaN\)/
                );
            });

            test("throws when the bound is Infinity", () => {
                expect(() => new MaxValueRule(Infinity)).toThrow(
                    /MaxValueRule received an invalid maximum bound \(Infinity\)/
                );
            });

            test("throws when the bound is -Infinity", () => {
                expect(() => new MaxValueRule(-Infinity)).toThrow(
                    /MaxValueRule received an invalid maximum bound \(-Infinity\)/
                );
            });

            test("accepts finite numeric bounds (including 0 and negatives)", () => {
                expect(() => new MaxValueRule(0)).not.toThrow();
                expect(() => new MaxValueRule(-1)).not.toThrow();
                expect(() => new MaxValueRule(Number.MIN_SAFE_INTEGER)).not.toThrow();
                expect(() => new MaxValueRule(Number.MAX_SAFE_INTEGER)).not.toThrow();
            });

            test("does not check non-finiteness for FieldReference bounds (deferred to runtime)", () => {
                expect(() => new MaxValueRule(new FieldReference<number>("max"))).not.toThrow();
            });

            test("the chain method `v.number().max(Infinity)` surfaces the throw at schema build time", () => {
                expect(() => v.schema({ age: v.number().max(Infinity) })).toThrow(
                    /MaxValueRule received an invalid maximum bound \(Infinity\)/
                );
            });
        });
    });

    describe("Strict comparison rules — non-finite literal threshold guard", () => {
        // `GreaterThanRule`, `LessThanRule`, `GreaterThanOrEqualRule`,
        // and `LessThanOrEqualRule` share the same NaN/non-finite
        // bug class as Min/Max/Between. A `GreaterThanRule(NaN)`
        // evaluates `value <= NaN` which is always false → the rule
        // silently passes every input. `Infinity` thresholds either
        // reject everything finite (`GreaterThanRule(Infinity)`) or
        // accept everything finite (`LessThanRule(Infinity)`) — both
        // outcomes are almost certainly a typo, not a deliberate
        // choice. The construction-time guard catches all four
        // shapes the same way it does for the inclusive bounds.

        const ruleCases: ReadonlyArray<{
            readonly name: string;
            readonly construct: (threshold: number) => unknown;
            readonly chain: (schemaThreshold: number) => unknown;
        }> = [
            {
                name: "GreaterThanRule",
                construct: (threshold) => new GreaterThanRule(threshold),
                chain: (threshold) => v.schema({ age: v.number().greaterThan(threshold) }),
            },
            {
                name: "LessThanRule",
                construct: (threshold) => new LessThanRule(threshold),
                chain: (threshold) => v.schema({ age: v.number().lessThan(threshold) }),
            },
            {
                name: "GreaterThanOrEqualRule",
                construct: (threshold) => new GreaterThanOrEqualRule(threshold),
                chain: (threshold) => v.schema({ age: v.number().greaterThanOrEqual(threshold) }),
            },
            {
                name: "LessThanOrEqualRule",
                construct: (threshold) => new LessThanOrEqualRule(threshold),
                chain: (threshold) => v.schema({ age: v.number().lessThanOrEqual(threshold) }),
            },
        ];

        for (const ruleCase of ruleCases)
        {
            describe(ruleCase.name, () => {
                test("throws when the threshold is NaN", () => {
                    expect(() => ruleCase.construct(NaN)).toThrow(
                        new RegExp(`${ruleCase.name} received an invalid threshold bound \\(NaN\\)`)
                    );
                });

                test("throws when the threshold is Infinity", () => {
                    expect(() => ruleCase.construct(Infinity)).toThrow(
                        new RegExp(`${ruleCase.name} received an invalid threshold bound \\(Infinity\\)`)
                    );
                });

                test("throws when the threshold is -Infinity", () => {
                    expect(() => ruleCase.construct(-Infinity)).toThrow(
                        new RegExp(`${ruleCase.name} received an invalid threshold bound \\(-Infinity\\)`)
                    );
                });

                test("accepts finite numeric thresholds (including 0 and negatives)", () => {
                    expect(() => ruleCase.construct(0)).not.toThrow();
                    expect(() => ruleCase.construct(-1)).not.toThrow();
                    expect(() => ruleCase.construct(42.5)).not.toThrow();
                });

                test("the chain method surfaces the throw at schema build time", () => {
                    expect(() => ruleCase.chain(NaN)).toThrow(
                        new RegExp(`${ruleCase.name} received an invalid threshold bound \\(NaN\\)`)
                    );
                });
            });
        }

        test("FieldReference thresholds are exempt across all four rules (deferred to runtime)", () => {
            // Single test for the ref-exemption since the helper's
            // dispatch is the same for every rule that uses it —
            // pinning it once is enough to guarantee the property,
            // and a per-rule test would just clone the assertion
            // without adding signal.
            const ref = new FieldReference<number>("threshold");

            expect(() => new GreaterThanRule(ref)).not.toThrow();
            expect(() => new LessThanRule(ref)).not.toThrow();
            expect(() => new GreaterThanOrEqualRule(ref)).not.toThrow();
            expect(() => new LessThanOrEqualRule(ref)).not.toThrow();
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

    describe("DateTimeBetweenRule (datetime fields)", () => {
        test("throws at construction time when both bounds are concrete LocalDate instances and low > high", () => {
            const earlier = LocalDate.of(2024, 1, 1);
            const later = LocalDate.of(2024, 12, 31);

            expect(() => v.schema({ when: v.localDate().between(later, earlier) })).toThrow(
                /DateTimeBetweenRule received an inverted range/
            );
        });

        test("the throw message names both inverted bound values so a developer can spot the typo without a debugger", () => {
            // Matches the convention used by `BetweenValueRule` —
            // `low (X) must not exceed high (Y)`. A previous version
            // of this rule emitted only the generic `low must not
            // exceed high` text without the bound values; that
            // regressed DX because the developer had to read the
            // schema by eye to find which two bounds were swapped.
            // Pinning the renderable bound values here keeps that
            // information in the error.
            const earlier = LocalDate.of(2024, 1, 1);
            const later = LocalDate.of(2024, 12, 31);

            expect(() => v.schema({ when: v.localDate().between(later, earlier) })).toThrow(
                /low \(2024-12-31\) must not exceed high \(2024-01-01\)/
            );
        });

        test("accepts equal bounds — a single-date range is legal", () => {
            const same = LocalDate.of(2024, 6, 15);

            expect(() => v.schema({ when: v.localDate().between(same, same) })).not.toThrow();
        });

        test("accepts ordinary bounds where low < high", () => {
            const earlier = LocalDate.of(2024, 1, 1);
            const later = LocalDate.of(2024, 12, 31);

            expect(() => v.schema({ when: v.localDate().between(earlier, later) })).not.toThrow();
        });

        test("does not check when either bound is a string (deferred to runtime parsing)", () => {
            // String bounds are parsed at runtime — parsing could
            // fail, the parse result could surprise (e.g. when the
            // parser's strictness contract changes). We skip the
            // literal check rather than half-validating; the
            // runtime comparison surfaces a problem if there is one.
            expect(() => v.schema({ when: v.localDate().between("2024-12-31", "2024-01-01") })).not.toThrow();
        });

        test("does not check when either bound is a FieldReference (deferred to runtime)", () => {
            expect(() => v.schema({
                startsAt: v.localDate().required(),
                when: v.localDate().between(v.ref("startsAt"), LocalDate.of(2024, 1, 1)),
            })).not.toThrow();
        });

        test("applies to other datetime fields the same way (Instant, Duration)", () => {
            const earlierInstant = Instant.fromIso("2024-01-01T00:00:00Z");
            const laterInstant = Instant.fromIso("2024-12-31T00:00:00Z");

            expect(() => v.schema({ when: v.instant().between(laterInstant, earlierInstant) })).toThrow(
                /DateTimeBetweenRule received an inverted range/
            );

            const shortDuration = Duration.ofMinutes(15);
            const longDuration = Duration.ofHours(8);

            expect(() => v.schema({ window: v.duration().between(longDuration, shortDuration) })).toThrow(
                /DateTimeBetweenRule received an inverted range/
            );
        });
    });
});
