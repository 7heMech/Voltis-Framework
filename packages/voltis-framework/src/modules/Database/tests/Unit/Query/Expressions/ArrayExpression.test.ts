import { describe, expect, test } from "bun:test";

import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { users } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";

/**
 * The array family. Its operators bind the whole comparand as one
 * array parameter; its three update expressions bind ONE element,
 * which is why each of them names itself when the element is not a
 * value the driver can carry.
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

describe("ArrayExpression", () => {
    describe("whole-array membership", () => {
        test.each([
            ["in", "or", "="],
            ["notIn", "and", "<>"],
        ] as const)("%s compares complete arrays, with %s joining the comparisons", (operation, logicalOperator, comparisonOperator) => {
            const first = ["a,b", "c"];
            const second = ["a", "b,c"];

            expect(users.tags[operation]([first, second]).node).toMatchObject({
                kind: "logical",
                operator: logicalOperator,
                operands: [
                    { kind: "binary", operator: comparisonOperator, right: { kind: "bind", value: first } },
                    { kind: "binary", operator: comparisonOperator, right: { kind: "bind", value: second } },
                ],
            });
        });

        test("empty membership keeps the existing empty-list semantics", () => {
            expect(users.tags.in([]).node).toMatchObject({ kind: "bind", value: false });
            expect(users.tags.notIn([]).node).toMatchObject({ kind: "bind", value: true });
        });

        test("a null list entry still fails before SQL, while a NULL within an array is a whole-array value", () => {
            expect(captureQueryBuildError(() => users.tags.in([null] as never)).message).toContain("holds null at position 0");
            expect(users.tags.in([[null]] as never).node).toMatchObject({
                kind: "logical", operands: [{ right: { kind: "bind", value: [null] } }],
            });
        });
    });

    describe("the array operators", () => {
        test.each([
            ["contains", "@>"],
            ["containedBy", "<@"],
            ["overlaps", "&&"],
        ])("%s emits %p with the whole comparand bound as one array", (verb, operator) => {
            const byVerb: Record<string, (other: readonly string[]) => { readonly node: unknown }> = {
                contains: (other) => users.tags.contains(other),
                containedBy: (other) => users.tags.containedBy(other),
                overlaps: (other) => users.tags.overlaps(other),
            };

            expect(byVerb[verb](["a", "b"]).node).toMatchObject({
                kind: "binary",
                operator,
                right: { kind: "bind", value: ["a", "b"] },
            });
        });

        test("an EMPTY comparand is accepted — an empty array is a legal operand, not a missing one", () => {
            expect(users.tags.contains([]).node).toMatchObject({ right: { kind: "bind", value: [] } });
        });

        test("includes() tests one element against the array", () => {
            expect(users.tags.includes("a").node).toMatchObject({ kind: "binary" });
        });

        test("length() asks the server for the first dimension's length and is numeric", () => {
            expect(users.tags.length().node).toMatchObject({
                kind: "function",
                name: "array_length",
                arguments: [{ kind: "column", column: "tags" }, { kind: "bind", value: 1 }],
            });
            expect(users.tags.length().family).toBe(ColumnFamily.Numeric);
        });

        test("length() is nullable — an empty array has no first dimension", () => {
            expect(users.tags.length().isNeverNull).toBe(false);
        });
    });

    describe("the update expressions", () => {
        test.each([
            ["append", "array_append"],
            ["prepend", "array_prepend"],
            ["remove", "array_remove"],
        ])("%s emits %p and stays in the array family", (verb, functionName) => {
            const byVerb: Record<string, (element: string) => { readonly node: unknown; readonly family: ColumnFamily }> = {
                append: (element) => users.tags.append(element),
                prepend: (element) => users.tags.prepend(element),
                remove: (element) => users.tags.remove(element),
            };

            expect(byVerb[verb]("a").node).toMatchObject({ kind: "function", name: functionName });
            expect(byVerb[verb]("a").family).toBe(ColumnFamily.Array);
        });

        test("prepend() puts the element first, so its arguments are the other way round", () => {
            expect(users.tags.prepend("a").node).toMatchObject({
                arguments: [{ kind: "bind", value: "a" }, { kind: "column", column: "tags" }],
            });
        });

        test.each([
            ["append", (): unknown => users.tags.append(undefined as never)],
            ["prepend", (): unknown => users.tags.prepend(undefined as never)],
            ["remove", (): unknown => users.tags.remove(undefined as never)],
        ])("%s names ITSELF when the element is not a database value", (verb, work) => {
            const error = captureQueryBuildError(work);

            expect(error.message).toContain(`the element given to ${verb}() is undefined, not a database value`);
            expect(error.message).toContain("use null for SQL NULL");
        });

        test("a promise element is refused with the domain's own remedy", () => {
            expect(captureQueryBuildError(() => users.tags.append(Promise.resolve("x") as never)).message)
                .toContain("await it before binding");
        });

        test("null IS a legal element — an array may hold NULLs", () => {
            expect(users.tags.append(null as never).node).toMatchObject({
                arguments: [{ kind: "column" }, { kind: "bind", value: null }],
            });
        });
    });
});
