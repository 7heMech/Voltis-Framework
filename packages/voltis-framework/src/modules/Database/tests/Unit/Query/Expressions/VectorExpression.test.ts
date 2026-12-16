import { describe, expect, test } from "bun:test";

import { ColumnFamily } from "#voltis/modules/Database/Schema/Types/ColumnFamily";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { users } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { vector } from "#voltis/modules/Database/Schema/Helpers/vector";

/**
 * The pgvector family. A comparand is validated against the column's
 * declared dimension count and bound as pgvector's own TEXT form under
 * a `::vector` cast — the extension type has a per-database OID, so
 * the text form is what both directions agree on.
 */

const VECTOR_CAST = { kind: "sql_type", typeName: "vector", schemaName: null, isUserDefined: false, isArray: false };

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

function boundVectorOf(expression: { readonly node: unknown }): unknown
{
    return (expression.node as { readonly right: { readonly value: unknown } }).right.value;
}

describe("VectorExpression", () => {
    describe("the distance operators", () => {
        test.each([
            ["l2Distance", "<->"],
            ["cosineDistance", "<=>"],
            ["innerProductDistance", "<#>"],
            ["l1Distance", "<+>"],
        ])("%s emits %p over a vector bound as text", (verb, operator) => {
            const byVerb: Record<string, (other: readonly number[]) => { readonly node: unknown }> = {
                l2Distance: (other) => users.embedding.l2Distance(other),
                cosineDistance: (other) => users.embedding.cosineDistance(other),
                innerProductDistance: (other) => users.embedding.innerProductDistance(other),
                l1Distance: (other) => users.embedding.l1Distance(other),
            };

            expect(byVerb[verb]([1, 2, 3]).node).toMatchObject({
                kind: "vector_distance",
                operator,
                right: { kind: "bind", value: "[1,2,3]", castTo: VECTOR_CAST },
            });
        });

        test("a distance is numeric, so it orders and compares like any number", () => {
            expect(users.embedding.l2Distance([1, 2, 3]).family).toBe(ColumnFamily.Numeric);
        });
    });

    describe("the text form a comparand binds as", () => {
        test.each([
            [[1, 2, 3], "[1,2,3]"],
            [[-0, 1, 2], "[0,1,2]"],
            [[1e-7, 1, 2], "[1e-7,1,2]"],
            [[1.5, -2.25, 0], "[1.5,-2.25,0]"],
        ])("%p binds as %p", (input, expected) => {
            expect(boundVectorOf(users.embedding.l2Distance(input))).toBe(expected);
        });
    });

    describe("a comparand is validated against the declaration", () => {
        test("a count that does not match the column's dimensions is refused, naming both", () => {
            const error = captureQueryBuildError(() => users.embedding.l2Distance([1, 2]));

            expect(error.message).toContain("a vector comparand must have 3 dimensions to match the column — received 2");
        });

        test.each([
            ["NaN", [1, 2, Number.NaN]],
            ["Infinity", [1, 2, Number.POSITIVE_INFINITY]],
        ])("a comparand holding %s is refused — pgvector stores finite components only", (_label, input) => {
            expect(captureQueryBuildError(() => users.embedding.l2Distance(input)).message)
                .toContain("a vector comparand must hold finite numbers only");
        });

        test.each([
            ["a string", "not-a-vector"],
            ["a number", 5],
            ["an object", { 0: 1 }],
        ])("a comparand that is %s is refused before anything is measured", (_label, input) => {
            expect(captureQueryBuildError(() => users.embedding.l2Distance(input as never)).message)
                .toContain("a vector comparand must be an array of numbers");
        });

        test("an undeclared dimension count accepts any length — nothing was promised to check against", () => {
            const loose = table("loose", { embedding: vector(2) });

            expect(loose.embedding.l2Distance([1, 2]).node).toMatchObject({ operator: "<->" });
        });
    });

    describe("membership is not defined for vectors", () => {
        test.each([
            ["in", (): unknown => users.embedding.in([[1, 2, 3]] as never)],
            ["notIn", (): unknown => users.embedding.notIn([[1, 2, 3]] as never)],
        ])("%s is refused, pointing at ordering by a distance instead", (_label, work) => {
            expect(captureQueryBuildError(work).message)
                .toContain("in() and notIn() are not defined for vectors — order by a distance instead");
        });
    });

    describe("dimensions()", () => {
        test("emits the server's own dimension function and is numeric", () => {
            expect(users.embedding.dimensions().node).toMatchObject({ kind: "function", name: "vector_dims" });
            expect(users.embedding.dimensions().family).toBe(ColumnFamily.Numeric);
        });
    });
});
