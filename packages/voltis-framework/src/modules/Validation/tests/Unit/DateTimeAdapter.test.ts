import { describe, expect, test } from "bun:test";

import { DateTimeAdapter } from "@voltis/modules/Validation/Internal/DateTimeAdapter";

/**
 * Internal coverage for the date-parsing adapter. `DateField` is
 * tested end-to-end elsewhere; this file pins the adapter's
 * `ParseResult` discriminated union and the three parsing entry
 * points so a regression in the wrapper is caught independently.
 */
describe("DateTimeAdapter", () => {
    describe("parseIso", () => {
        test("parses a fully-specified ISO 8601 string with UTC zone", () => {
            const result = DateTimeAdapter.parseIso("2026-06-15T10:00:00Z");

            expect(result.ok).toBe(true);
            if (result.ok)
            {
                expect(result.date).toBeInstanceOf(Date);
                expect(result.date.toISOString()).toBe("2026-06-15T10:00:00.000Z");
            }
        });

        test("parses an ISO date+time with explicit offset", () => {
            const result = DateTimeAdapter.parseIso("2026-06-15T10:00:00+02:00");

            expect(result.ok).toBe(true);
            if (result.ok)
            {
                // 10:00 +02:00 is 08:00 UTC.
                expect(result.date.toISOString()).toBe("2026-06-15T08:00:00.000Z");
            }
        });

        test("returns a failure result for malformed input rather than throwing", () => {
            const result = DateTimeAdapter.parseIso("not-a-date");

            expect(result.ok).toBe(false);
            if (!result.ok)
            {
                expect(typeof result.reason).toBe("string");
                expect(result.reason.length).toBeGreaterThan(0);
            }
        });

        test("returns a failure result for empty input", () => {
            const result = DateTimeAdapter.parseIso("");

            expect(result.ok).toBe(false);
        });
    });

    describe("parseFormat", () => {
        test("parses a date-only string with a yyyy-MM-dd token", () => {
            const result = DateTimeAdapter.parseFormat("2026-06-15", "yyyy-MM-dd");

            expect(result.ok).toBe(true);
            if (result.ok)
            {
                expect(result.date.getUTCFullYear()).toBe(2026);
                expect(result.date.getUTCMonth()).toBe(5); // June (0-indexed)
                expect(result.date.getUTCDate()).toBe(15);
            }
        });

        test("parses non-standard separator formats", () => {
            const result = DateTimeAdapter.parseFormat("15/06/2026 14:30", "dd/MM/yyyy HH:mm");

            expect(result.ok).toBe(true);
        });

        test("returns a failure result when the input doesn't match the format token", () => {
            const result = DateTimeAdapter.parseFormat("2026-06-15", "dd/MM/yyyy");

            expect(result.ok).toBe(false);
        });
    });

    describe("fromValue", () => {
        test("a valid Date instance is returned as-is", () => {
            const input = new Date("2026-06-15T10:00:00Z");
            const result = DateTimeAdapter.fromValue(input);

            expect(result.ok).toBe(true);
            if (result.ok)
            {
                expect(result.date).toBe(input);
            }
        });

        test("an invalid Date instance is rejected (NaN-valued)", () => {
            const result = DateTimeAdapter.fromValue(new Date("not-a-date"));

            expect(result.ok).toBe(false);
        });

        test("a string is parsed as ISO by default (no format token)", () => {
            const result = DateTimeAdapter.fromValue("2026-06-15T10:00:00Z");

            expect(result.ok).toBe(true);
        });

        test("a string is parsed with the supplied format when provided", () => {
            const result = DateTimeAdapter.fromValue("2026-06-15", "yyyy-MM-dd");

            expect(result.ok).toBe(true);
        });

        test("a malformed string produces a failure with a reason", () => {
            const result = DateTimeAdapter.fromValue("not-a-date");

            expect(result.ok).toBe(false);
            if (!result.ok)
            {
                expect(typeof result.reason).toBe("string");
            }
        });
    });

    describe("compare", () => {
        test("returns -1 when left is earlier", () => {
            const earlier = new Date("2026-06-15T00:00:00Z");
            const later = new Date("2026-06-15T01:00:00Z");

            expect(DateTimeAdapter.compare(earlier, later)).toBe(-1);
        });

        test("returns 1 when left is later", () => {
            const earlier = new Date("2026-06-15T00:00:00Z");
            const later = new Date("2026-06-15T01:00:00Z");

            expect(DateTimeAdapter.compare(later, earlier)).toBe(1);
        });

        test("returns 0 when the two dates have identical millis (even if different Date instances)", () => {
            const a = new Date("2026-06-15T00:00:00Z");
            const b = new Date("2026-06-15T00:00:00Z");

            expect(DateTimeAdapter.compare(a, b)).toBe(0);
        });

        test("distinguishes between dates that differ by a single millisecond", () => {
            const a = new Date("2026-06-15T00:00:00.000Z");
            const b = new Date("2026-06-15T00:00:00.001Z");

            expect(DateTimeAdapter.compare(a, b)).toBe(-1);
        });

        describe("invalid-date guard", () => {
            // Pre-fix, `compare` fell through to `return 0` when
            // either side was an Invalid Date — every `<` / `>`
            // comparison against `NaN` returns `false`, so the
            // naïve three-way ladder reported every invalid date
            // as "equal" to every bound. That broke the contract
            // of comparison rules whose failure condition is a
            // strict ordering (`AfterOrEqualRule` fails on `< 0`,
            // `BeforeOrEqualRule` on `> 0`, `BetweenDatesRule` on
            // either) — those rules would silently accept invalid
            // input that should never have reached them.
            //
            // The current validation pipeline filters invalid
            // dates upstream, so this guard is a defensive
            // trip-wire rather than a user-reachable bug today.
            // The tests below pin both the throw behaviour itself
            // and the precondition contract so a future caller
            // that bypasses the upstream filter is caught loudly.

            test("throws when the left date is invalid", () => {
                const invalid = new Date("not-a-date");
                const valid   = new Date("2024-01-01T00:00:00Z");

                expect(() => DateTimeAdapter.compare(invalid, valid))
                    .toThrow(/invalid Date/);
            });

            test("throws when the right date is invalid", () => {
                const valid   = new Date("2024-01-01T00:00:00Z");
                const invalid = new Date("not-a-date");

                expect(() => DateTimeAdapter.compare(valid, invalid))
                    .toThrow(/invalid Date/);
            });

            test("throws when both dates are invalid", () => {
                const a = new Date("not-a-date");
                const b = new Date(Number.NaN);

                expect(() => DateTimeAdapter.compare(a, b))
                    .toThrow(/invalid Date/);
            });

            test("error message points the caller at the upstream filter", () => {
                // The fix is most useful if the failure message
                // names the right escape hatch — a developer
                // hitting this in a future refactor should know
                // exactly which helper they were supposed to go
                // through first.
                const invalid = new Date("not-a-date");
                const valid   = new Date("2024-01-01T00:00:00Z");

                expect(() => DateTimeAdapter.compare(invalid, valid))
                    .toThrow(/fromValue/);
            });

            test("valid dates with extreme but finite millis are NOT treated as invalid", () => {
                // Boundary check: very large finite timestamps
                // (still within the Date range) must continue to
                // compare normally — the guard is specifically
                // for NaN, not "outside the usual range".
                const epoch    = new Date(0);
                const farFuture = new Date(8_640_000_000_000_000);  // Date.prototype max

                expect(() => DateTimeAdapter.compare(epoch, farFuture)).not.toThrow();
                expect(DateTimeAdapter.compare(epoch, farFuture)).toBe(-1);
            });
        });
    });
});
