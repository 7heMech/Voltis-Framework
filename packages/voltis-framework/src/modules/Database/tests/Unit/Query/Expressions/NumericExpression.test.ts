import { describe, expect, test } from "bun:test";

import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { users } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";

/**
 * The numeric family. `round()` is the shape that matters: Postgres
 * offers a two-argument `round` for `numeric` and for nothing else, so
 * the places form casts its receiver — which makes the result a
 * numeric string under the pinned type map, not a number.
 */

function captureQueryBuildError(work: () => unknown): QueryBuildError
{
    try
    {
        work();
    }
    catch (thrown)
    {
        expect(thrown).toBeInstanceOf(QueryBuildError);

        return thrown as QueryBuildError;
    }

    throw new Error("expected the call to throw QueryBuildError, but it returned");
}

describe("NumericExpression", () => {
    describe("comparisons and ranges", () => {
        test.each([
            ["gt", ">"],
            ["gte", ">="],
            ["lt", "<"],
            ["lte", "<="],
        ])("%s emits %p with the value bound", (verb, operator) => {
            const byVerb: Record<string, (value: number) => { readonly node: unknown }> = {
                gt: (value) => users.loginCount.gt(value),
                gte: (value) => users.loginCount.gte(value),
                lt: (value) => users.loginCount.lt(value),
                lte: (value) => users.loginCount.lte(value),
            };

            expect(byVerb[verb](5).node).toMatchObject({ kind: "binary", operator, right: { kind: "bind", value: 5 } });
        });

        test("between() carries both bounds on one node, and notBetween() negates it", () => {
            expect(users.loginCount.between(1, 5).node).toEqual({
                kind: "between",
                expression: { kind: "column", table: "users", column: "login_count", property: "loginCount" },
                low: { kind: "bind", value: 1, castTo: null },
                high: { kind: "bind", value: 5, castTo: null },
                negated: false,
            });
            expect(users.loginCount.notBetween(1, 5).node).toMatchObject({ negated: true });
        });

        test("a bound may be an EXPRESSION, and its aliases are carried", () => {
            expect(users.loginCount.between(users.balance as never, 5).node).toMatchObject({ low: { kind: "column", column: "balance" } });
        });
    });

    describe("arithmetic", () => {
        test.each([
            ["plus", "+"],
            ["minus", "-"],
            ["times", "*"],
            ["dividedBy", "/"],
            ["modulo", "%"],
        ])("%s emits %p", (verb, operator) => {
            const byVerb: Record<string, (value: number) => { readonly node: unknown }> = {
                plus: (value) => users.loginCount.plus(value),
                minus: (value) => users.loginCount.minus(value),
                times: (value) => users.loginCount.times(value),
                dividedBy: (value) => users.loginCount.dividedBy(value),
                modulo: (value) => users.loginCount.modulo(value),
            };

            expect(byVerb[verb](2).node).toMatchObject({ kind: "binary", operator });
        });

        test("an arithmetic operand may be an expression rather than a value", () => {
            expect(users.loginCount.plus(users.loginCount as never).node).toMatchObject({ right: { kind: "column", column: "login_count" } });
        });

        test("negate() is a unary minus and abs() a function — both stay numeric", () => {
            expect(users.loginCount.negate().node).toMatchObject({ kind: "unary", operator: "-" });
            expect(users.loginCount.abs().node).toMatchObject({ kind: "function", name: "abs" });
            expect(users.loginCount.negate().family).toBe(ColumnFamily.Numeric);
        });

        test("the result keeps the receiver's declared decode, so a bigint's arithmetic still decodes as declared", () => {
            expect(users.bigCountNumber.plus(1).decode).toBe(DeclaredDecode.Number);
        });
    });

    describe("round()", () => {
        test("the no-argument form emits the ONE-argument function and keeps the receiver's own type", () => {
            expect(users.balance.round().node).toEqual({
                kind: "function",
                name: "round",
                arguments: [{ kind: "column", table: "users", column: "balance", property: "balance" }],
            });
        });

        test("the places form casts the receiver to numeric — Postgres has no two-argument round for anything else", () => {
            expect(users.balance.round(2).node).toEqual({
                kind: "function",
                name: "round",
                arguments: [
                    {
                        kind: "cast",
                        expression: { kind: "column", table: "users", column: "balance", property: "balance" },
                        targetType: { kind: "sql_type", typeName: "numeric", schemaName: null, isUserDefined: false, isArray: false },
                    },
                    { kind: "bind", value: 2, castTo: null },
                ],
            });
        });

        test("the places form casts an INTEGER receiver the same way — the cast is what makes the function exist", () => {
            expect(users.loginCount.round(2).node).toMatchObject({
                arguments: [{ kind: "cast", targetType: { typeName: "numeric" } }, { kind: "bind", value: 2 }],
            });
        });

        test("the rounded value declares no decode — a numeric result arrives as an exact string, never bent through a float", () => {
            expect(users.balance.round(2).decode).toBe(DeclaredDecode.None);
        });

        test("round(0) is the places form, not the bare one — an explicit zero is a deliberate ask", () => {
            expect(users.balance.round(0).node).toMatchObject({ arguments: [{ kind: "cast" }, { kind: "bind", value: 0 }] });
        });

        test.each([
            ["a negative count", -1],
            ["a fraction", 1.5],
            ["NaN", Number.NaN],
            ["Infinity", Number.POSITIVE_INFINITY],
            ["a count past the safe-integer ceiling", 2 ** 53],
        ])("%s of decimal places is refused, echoing the value", (_label, places) => {
            const error = captureQueryBuildError(() => users.balance.round(places));

            expect(error.message).toContain("round() takes a non-negative integer number of decimal places — received");
            expect(error.message).toContain(String(places));
        });
    });

    describe("the declared decodes", () => {
        test("a column declared with a decode carries it onto its reference, and a plain one carries none", () => {
            expect(users.bigCountNumber.decode).toBe(DeclaredDecode.Number);
            expect(users.bigCount.decode).toBe(DeclaredDecode.None);
        });

        test("the decode rides derived values too, so an arithmetic result still decodes as declared", () => {
            expect(users.bigCountNumber.plus(1).decode).toBe(DeclaredDecode.Number);
        });
    });
});
