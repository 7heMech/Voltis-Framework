import { describe, expect, test } from "bun:test";

import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { allOf } from "@voltis/modules/Database/Query/Helpers/allOf";
import { and } from "@voltis/modules/Database/Query/Helpers/and";
import { anyOf } from "@voltis/modules/Database/Query/Helpers/anyOf";
import { cast } from "@voltis/modules/Database/Query/Helpers/cast";
import { coalesce } from "@voltis/modules/Database/Query/Helpers/coalesce";
import { greatest } from "@voltis/modules/Database/Query/Helpers/greatest";
import { json } from "@voltis/modules/Database/Schema/Helpers/json";
import { jsonb } from "@voltis/modules/Database/Schema/Helpers/jsonb";
import { least } from "@voltis/modules/Database/Query/Helpers/least";
import { noneOf } from "@voltis/modules/Database/Query/Helpers/noneOf";
import { not } from "@voltis/modules/Database/Query/Helpers/not";
import { nullif } from "@voltis/modules/Database/Query/Helpers/nullif";
import { or } from "@voltis/modules/Database/Query/Helpers/or";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { users } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";

/**
 * The n-ary helpers are the composition points an encrypted column
 * could otherwise slip through: each picks ONE argument as its family
 * source, so a guard on that argument alone would leave every other
 * position open. They also decide never-nullness for the keyset guard,
 * which is why `coalesce()` DERIVES it rather than claiming it.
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

describe("the n-ary expression helpers", () => {
    describe("coalesce()", () => {
        test("emits the coalesce function over every argument, in order", () => {
            expect(coalesce(users.name, "unknown").node).toMatchObject({
                kind: "function",
                name: "coalesce",
                arguments: [{ kind: "column", column: "name" }, { kind: "bind", value: "unknown" }],
            });
        });

        test("takes its family from the first expression argument", () => {
            expect(coalesce(users.name, "unknown").family).toBe(ColumnFamily.Text);
        });

        test.each([
            ["a nullable column and a value", true, (): { readonly isNeverNull: boolean } => coalesce(users.name, "unknown")],
            ["two nullable columns", false, (): { readonly isNeverNull: boolean } => coalesce(users.name, users.updatedAt as never)],
            ["a nullable column and null", false, (): { readonly isNeverNull: boolean } => coalesce(users.name, null as never)],
        ])("Regression: over %s it DERIVES never-null as %p", (_label, expected, build) => {
            // Claiming never-null unconditionally defeated the very
            // keyset guard whose message recommends coalesce().
            expect(build().isNeverNull).toBe(expected);
        });

        test("with no argument it is refused", () => {
            expect(captureQueryBuildError(() => coalesce()).message).toContain("coalesce() needs at least one argument");
        });
    });

    describe("greatest() and least()", () => {
        test.each([
            ["greatest", "greatest", (): { readonly node: unknown } => greatest(users.loginCount, 5)],
            ["least", "least", (): { readonly node: unknown } => least(users.loginCount, 5)],
        ])("%s emits %p over its arguments", (_label, functionName, build) => {
            expect(build().node).toMatchObject({ kind: "function", name: functionName });
        });

        test.each([
            ["greatest", (): unknown => greatest()],
            ["least", (): unknown => least()],
        ])("%s with no argument is refused", (verb, work) => {
            expect(captureQueryBuildError(work).message).toContain(`${verb}() needs at least one argument`);
        });

        test("both derive never-nullness from their arguments rather than claiming it", () => {
            expect(greatest(users.name, "z").isNeverNull).toBe(true);
            expect(greatest(users.name, users.updatedAt as never).isNeverNull).toBe(false);
        });
    });

    describe("every argument is judged, not only the family source", () => {
        test.each([
            ["coalesce", (): unknown => coalesce(users.email, users.journal as never)],
            ["greatest", (): unknown => greatest(users.email, users.journal as never)],
            ["least", (): unknown => least(users.email, users.journal as never)],
            ["nullif", (): unknown => nullif(users.email, users.journal as never)],
        ])("%s refuses an encrypted column in a LATER position, where the family source is plaintext", (verb, work) => {
            const error = captureQueryBuildError(work);

            expect(error.message).toContain(`${verb}() cannot take the encrypted column 'journal' of 'users'`);
            expect(error.message).toContain("a plaintext bound beside it would cross the wire in the clear");
        });

        test.each([
            ["coalesce", "coalesce() argument 2", (): unknown => coalesce(users.name, undefined as never)],
            ["greatest", "greatest() argument 2", (): unknown => greatest(users.loginCount, undefined as never)],
            ["least", "least() argument 2", (): unknown => least(users.loginCount, undefined as never)],
            ["nullif", "nullif() argument 2", (): unknown => nullif(users.email, undefined as never)],
        ])("%s names the POSITION of a non-value argument", (_label, subject, work) => {
            const error = captureQueryBuildError(work);

            expect(error.message).toContain(`${subject} is undefined, not a database value`);
            expect(error.message).toContain("use null for SQL NULL");
        });

        test("null stays legal in coalesce() — it is what the function is for", () => {
            expect(coalesce(users.name, null as never).node).toMatchObject({ arguments: [{ kind: "column" }, { kind: "bind", value: null }] });
        });

        test("a promise argument is refused with the domain's own remedy", () => {
            expect(captureQueryBuildError(() => coalesce(users.name, Promise.resolve("x") as never)).message)
                .toContain("await it before binding");
        });
    });

    describe("cast()", () => {
        test("casts an expression to a declared type", () => {
            expect(cast(users.loginCount, text()).node).toMatchObject({
                kind: "cast",
                targetType: { kind: "sql_type", typeName: "text" },
            });
        });

        test("the cast's family follows the TARGET declaration, so the result carries the target's operators", () => {
            expect(cast(users.email, jsonb()).family).toBe(ColumnFamily.Jsonb);
        });

        test("casting to json() yields the narrowed surface, not the jsonb one", () => {
            const casted = cast(users.email, json()) as never as { readonly supportsJsonbOperators: boolean };

            expect(casted.supportsJsonbOperators).toBe(false);
        });

        test("casting an ENCRYPTED column is refused — the cast would work on the token", () => {
            expect(captureQueryBuildError(() => cast(users.journal as never, text())).message)
                .toContain("cast() cannot cast an encrypted column");
        });
    });

    describe("the logical helpers", () => {
        test.each([
            ["and", "and", (): { readonly node: unknown } => and(users.active.eq(true), users.email.eq("a"))],
            ["or", "or", (): { readonly node: unknown } => or(users.active.eq(true), users.email.eq("a"))],
            ["allOf", "and", (): { readonly node: unknown } => allOf(["a", "b"], (value) => users.email.eq(value))],
            ["anyOf", "or", (): { readonly node: unknown } => anyOf(["a", "b"], (value) => users.email.eq(value))],
        ])("%s combines under %p", (_label, operator, build) => {
            expect(build().node).toMatchObject({ kind: "logical", operator });
        });

        test("a single condition is returned as itself rather than wrapped in a one-operand list", () => {
            expect(and(users.active.eq(true)).node).toMatchObject({ kind: "binary", operator: "=" });
        });

        test.each([
            ["and", (): unknown => and()],
            ["or", (): unknown => or()],
            ["allOf", (): unknown => allOf([], (value: string) => users.email.eq(value))],
            ["anyOf", (): unknown => anyOf([], (value: string) => users.email.eq(value))],
            ["noneOf", (): unknown => noneOf([], (value: string) => users.email.eq(value))],
        ])("%s with nothing to combine is refused rather than answering a constant", (_label, work) => {
            expect(captureQueryBuildError(work).message).toContain("needs at least one condition");
        });

        test("noneOf() negates the disjunction the predicate produced", () => {
            expect(noneOf(["a", "b"], (value: string) => users.email.eq(value)).node).toMatchObject({ kind: "unary", operator: "not" });
        });

        test("allOf() maps its predicate over the list, so one call covers a whole column set", () => {
            const combined = allOf(["a", "b", "c"], (value: string) => users.email.ne(value));

            expect(combined.node.kind === "logical" && combined.node.operands.length).toBe(3);
        });

        test("not() negates one condition", () => {
            expect(not(users.active.eq(true)).node).toMatchObject({ kind: "unary", operator: "not" });
        });
    });
});
