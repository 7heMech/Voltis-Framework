import { describe, expect, test } from "bun:test";

import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import { FrameBoundKind } from "@voltis/modules/Database/Query/Ast/FrameBoundKind";
import { FrameMode } from "@voltis/modules/Database/Query/Ast/FrameMode";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { arrayAgg } from "@voltis/modules/Database/Query/Helpers/arrayAgg";
import { avg } from "@voltis/modules/Database/Query/Helpers/avg";
import { boolAnd } from "@voltis/modules/Database/Query/Helpers/boolAnd";
import { boolOr } from "@voltis/modules/Database/Query/Helpers/boolOr";
import { count } from "@voltis/modules/Database/Query/Helpers/count";
import { countDistinct } from "@voltis/modules/Database/Query/Helpers/countDistinct";
import { denseRank } from "@voltis/modules/Database/Query/Helpers/denseRank";
import { firstValue } from "@voltis/modules/Database/Query/Helpers/firstValue";
import { jsonbAgg } from "@voltis/modules/Database/Query/Helpers/jsonbAgg";
import { lag } from "@voltis/modules/Database/Query/Helpers/lag";
import { lastValue } from "@voltis/modules/Database/Query/Helpers/lastValue";
import { lead } from "@voltis/modules/Database/Query/Helpers/lead";
import { max } from "@voltis/modules/Database/Query/Helpers/max";
import { min } from "@voltis/modules/Database/Query/Helpers/min";
import { ntile } from "@voltis/modules/Database/Query/Helpers/ntile";
import { rank } from "@voltis/modules/Database/Query/Helpers/rank";
import { rowNumber } from "@voltis/modules/Database/Query/Helpers/rowNumber";
import { stringAgg } from "@voltis/modules/Database/Query/Helpers/stringAgg";
import { sum } from "@voltis/modules/Database/Query/Helpers/sum";
import { tsHeadline } from "@voltis/modules/Database/Query/Helpers/tsHeadline";
import { tsRank } from "@voltis/modules/Database/Query/Helpers/tsRank";
import { tsRankCd } from "@voltis/modules/Database/Query/Helpers/tsRankCd";
import { users } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";

/**
 * Aggregates and window functions. Two facts here are the kind that
 * only a test notices: which aggregates can answer NULL (all but
 * `count`, including the two boolean ones over zero rows), and that
 * ciphertext is refused wherever an aggregate or a window would
 * compare cells to each other.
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

describe("aggregates", () => {
    describe("each aggregate's own facts", () => {
        test.each([
            ["count", "count", "count", ColumnFamily.Numeric, DeclaredDecode.Number, true, (): unknown => count()],
            ["sum", "sum", "sum", ColumnFamily.Numeric, DeclaredDecode.None, false, (): unknown => sum(users.loginCount)],
            ["avg", "avg", "avg", ColumnFamily.Numeric, DeclaredDecode.None, false, (): unknown => avg(users.loginCount)],
            ["min", "min", "min", ColumnFamily.Text, DeclaredDecode.None, false, (): unknown => min(users.email)],
            ["max", "max", "max", ColumnFamily.Text, DeclaredDecode.None, false, (): unknown => max(users.email)],
            ["boolAnd", "bool_and", "boolAnd", ColumnFamily.Boolean, DeclaredDecode.None, false, (): unknown => boolAnd(users.active as never)],
            ["boolOr", "bool_or", "boolOr", ColumnFamily.Boolean, DeclaredDecode.None, false, (): unknown => boolOr(users.active as never)],
        ])("%s emits %p under the key %p, in the %s family", (_label, functionName, defaultKey, family, decode, neverNull, build) => {
            const expression = build() as {
                readonly node: { readonly kind: string; readonly name: string };
                readonly $as: string | null;
                readonly family: ColumnFamily;
                readonly decode: DeclaredDecode;
                readonly isNeverNull: boolean;
            };

            expect(expression.node.kind).toBe("aggregate");
            expect(expression.node.name).toBe(functionName);
            expect(expression.$as).toBe(defaultKey);
            expect(expression.family).toBe(family);
            expect(expression.decode).toBe(decode);
            expect(expression.isNeverNull).toBe(neverNull);
        });

        test("count() is the ONLY never-null aggregate — every other one answers NULL over zero rows", () => {
            expect(count().isNeverNull).toBe(true);
            expect(sum(users.loginCount).isNeverNull).toBe(false);
            expect(avg(users.loginCount).isNeverNull).toBe(false);
        });

        test("Regression: boolAnd and boolOr are nullable — an aggregate over zero rows is NULL, boolean or not", () => {
            // Claiming never-null let them through the keyset guard,
            // and typed the cell `boolean` where a row could carry null.
            expect(boolAnd(users.active as never).isNeverNull).toBe(false);
            expect(boolOr(users.active as never).isNeverNull).toBe(false);
        });

        test("count() with no argument takes no arguments — the star form", () => {
            expect(count().node).toMatchObject({ kind: "aggregate", name: "count", arguments: [], distinct: false, filter: null });
        });

        test("count(expression) carries the expression as its one argument", () => {
            expect(count(users.email).node).toMatchObject({ arguments: [{ kind: "column", column: "email" }] });
        });

        test("stringAgg and arrayAgg carry their own shapes", () => {
            expect(stringAgg(users.email, ",").node).toMatchObject({ kind: "aggregate", name: "string_agg" });
            expect(arrayAgg(users.email).node).toMatchObject({ name: "array_agg" });
        });

        test("jsonbAgg() answers a jsonb document — nullable over zero rows, decoded as JSON rather than as its argument's type", () => {
            const aggregated = jsonbAgg(users.email);

            expect(aggregated.node).toMatchObject({ kind: "aggregate", name: "jsonb_agg", arguments: [users.email.node] });
            expect(aggregated.family).toBe(ColumnFamily.Jsonb);
            expect(aggregated.decode).toBe(DeclaredDecode.None);
            expect(aggregated.isNeverNull).toBe(false);
            expect(aggregated.$as).toBe("jsonbAgg");
        });
    });

    describe("distinct() and filter()", () => {
        test("distinct() flags the aggregate node without changing its name or arguments", () => {
            const distinctCount = count(users.email).distinct();

            expect(distinctCount.node).toMatchObject({ name: "count", distinct: true });
        });

        test("filter() carries the condition onto the node and unions its aliases", () => {
            expect(count().filter(users.active.eq(true)).node).toMatchObject({
                filter: { kind: "binary", operator: "=", left: { kind: "column", column: "active" } },
            });
        });

        test("countDistinct() is the distinct spelling of count()", () => {
            expect(countDistinct(users.email).node).toMatchObject({ name: "count", distinct: true });
        });
    });

    describe("ciphertext is refused wherever cells are compared to each other", () => {
        test("count(column) over an encrypted column is ALLOWED — counting rows compares nothing", () => {
            expect(count(users.journal).node).toMatchObject({ name: "count" });
        });

        test.each([
            ["countDistinct", (): unknown => countDistinct(users.journal as never)],
            ["count(...).distinct()", (): unknown => (count(users.journal) as never as { distinct(): unknown }).distinct()],
        ])("%s is refused — every token is distinct, so the answer would be the row count", (_label, work) => {
            const error = captureQueryBuildError(work);

            expect(error.message).toContain("distinct() cannot de-duplicate an encrypted column's cells");
            expect(error.message).toContain("ciphertext is randomised per encryption");
            expect(error.message).toContain("count the distinct plaintexts in the application");
        });

        test.each([
            ["stringAgg", (): unknown => stringAgg(users.journal as never, ",")],
            ["tsRank", (): unknown => tsRank(users.journal as never, users.search as never)],
            ["tsRankCd", (): unknown => tsRankCd(users.journal as never, users.search as never)],
            ["tsHeadline", (): unknown => tsHeadline(users.journal as never, users.search as never)],
        ])("%s refuses an encrypted argument, naming the column", (verb, work) => {
            const error = captureQueryBuildError(work);

            expect(error.message).toContain(`${verb}() cannot take the encrypted column 'journal' of 'users'`);
        });

        test("min() and max() over an encrypted column are refused as aggregates over ciphertext", () => {
            expect(captureQueryBuildError(() => min(users.journal as never)).message).toContain("cannot aggregate an encrypted column");
        });
    });

    describe("over()", () => {
        test("turns the aggregate into a window function carrying its spec", () => {
            const windowed = count().over({ partitionBy: [users.plan] });

            expect(windowed.node).toMatchObject({
                kind: "window_function",
                name: "count",
                over: { kind: "window_spec" },
            });
        });

        test("Regression: a DISTINCT aggregate cannot be windowed, and the refusal names the call that reaches it", () => {
            // The rebuild dropped the flag silently, so
            // `countDistinct(x).over(...)` answered a plain count — a
            // plausible, larger number with nothing reporting it.
            const error = captureQueryBuildError(() => countDistinct(users.email).over({ partitionBy: [users.plan] }));

            expect(error.message).toContain("over() cannot window a distinct aggregate");
            expect(error.message).toContain("the server has no distinct form for a window function");
            expect(error.message).toContain("0A000");
            expect(error.message).toContain("countDistinct()");
        });

        test.each([
            ["over({ partitionBy })", (): unknown => count().over({ partitionBy: [users.journal as never] })],
        ])("%s refuses an encrypted partition — every row would form its own partition", (_label, work) => {
            const error = captureQueryBuildError(work);

            expect(error.message).toContain("a window cannot partition by the encrypted column 'journal' of 'users'");
            expect(error.message).toContain("partition by another column");
        });

        test("a named window is referenced by name rather than by spec", () => {
            expect(count().over("monthly").node).toMatchObject({
                kind: "window_function",
                over: { kind: "window_name", name: "monthly" },
            });
        });

        test("an empty window name is refused", () => {
            expect(captureQueryBuildError(() => count().over("")).message)
                .toContain("a window name must be a non-empty name without NUL characters");
        });

        test("a frame's bounds ride the spec: a preceding offset binds as a non-negative integer, the end defaults to nothing", () => {
            const windowed = count().over({ orderBy: [users.id.asc()], frame: { mode: FrameMode.Rows, start: { bound: FrameBoundKind.Preceding, offset: 2 } } });

            expect(windowed.node).toMatchObject({
                over: { kind: "window_spec", frame: { kind: "frame", mode: "rows", start: { kind: "frame_bound", bound: "preceding", offset: 2 }, end: null } },
            });
        });

        test("a preceding or following frame bound with no offset at all is refused", () => {
            const error = captureQueryBuildError(() =>
                count().over({ orderBy: [users.id.asc()], frame: { mode: FrameMode.Rows, start: { bound: FrameBoundKind.Following } } })
            );

            expect(error.message).toContain("a 'following' frame bound needs a non-negative integer offset");
        });

        test.each([
            ["a negative offset", -1],
            ["a fractional offset", 1.5],
            ["NaN", Number.NaN],
            ["an offset past the safe-integer ceiling", 2 ** 53],
        ])("a preceding or following frame bound with %s is refused", (_label, offset) => {
            const error = captureQueryBuildError(() =>
                count().over({ orderBy: [users.id.asc()], frame: { mode: FrameMode.Rows, start: { bound: FrameBoundKind.Following, offset } } })
            );

            expect(error.message).toContain("a 'following' frame bound needs a non-negative integer offset");
        });

        test.each([
            ["current row", FrameBoundKind.CurrentRow],
            ["unbounded preceding", FrameBoundKind.UnboundedPreceding],
            ["unbounded following", FrameBoundKind.UnboundedFollowing],
        ])("a %s frame bound carrying an offset is refused — the bound takes none", (_label, bound) => {
            const error = captureQueryBuildError(() =>
                count().over({ orderBy: [users.id.asc()], frame: { mode: FrameMode.Range, start: { bound: FrameBoundKind.UnboundedPreceding }, end: { bound, offset: 1 } } })
            );

            expect(error.message).toContain(`a '${bound}' frame bound takes no offset`);
        });
    });

    describe("the window functions", () => {
        test.each([
            ["rowNumber", "row_number", true, (): unknown => rowNumber().over({ orderBy: [users.id.asc()] })],
            ["rank", "rank", true, (): unknown => rank().over({ orderBy: [users.id.asc()] })],
            ["denseRank", "dense_rank", true, (): unknown => denseRank().over({ orderBy: [users.id.asc()] })],
        ])("%s emits %p and is never-null", (_label, functionName, neverNull, build) => {
            const expression = build() as { readonly node: { readonly name: string }; readonly isNeverNull: boolean };

            expect(expression.node.name).toBe(functionName);
            expect(expression.isNeverNull).toBe(neverNull);
        });

        test("lag() and lead() carry the column and keep its family", () => {
            expect(lag(users.plan).family).toBe(users.plan.family);
            expect(lead(users.email).node).toMatchObject({ name: "lead" });
        });

        test("firstValue() and lastValue() carry the expression they read, keeping its family", () => {
            expect(firstValue(users.email).node).toMatchObject({ name: "first_value" });
            expect(lastValue(users.email).node).toMatchObject({ name: "last_value", arguments: [users.email.node] });
            expect(lastValue(users.email).family).toBe(users.email.family);
        });

        test.each([
            ["lag", "lag", (): unknown => lag(users.journal as never)],
            ["lead", "lead", (): unknown => lead(users.journal as never)],
            ["firstValue", "first_value", (): unknown => firstValue(users.journal as never)],
            ["lastValue", "last_value", (): unknown => lastValue(users.journal as never)],
        ])("%s() refuses an encrypted column at the call, before over() — the refusal names the SQL function %p", (_label, functionName, work) => {
            // The helper reads one row's cell from another row's
            // position: over ciphertext that hands back a token typed
            // as the plaintext, so the column is refused before any
            // window spec exists.
            const error = captureQueryBuildError(work);

            expect(error.message).toContain(`${functionName}() cannot window over an encrypted column`);
            expect(error.message).toContain("the database holds only its ciphertext");
        });

        test.each([
            ["a negative offset", -1, "lag() needs a non-negative integer offset — received -1"],
            ["a fractional offset", 1.5, "lag() needs a non-negative integer offset — received 1.5"],
        ])("lag() with %s is refused", (_label, offset, phrase) => {
            expect(captureQueryBuildError(() => lag(users.email, offset)).message).toContain(phrase);
        });

        test.each([
            ["a negative offset", -1, "lead() needs a non-negative integer offset — received -1"],
            ["NaN", Number.NaN, "lead() needs a non-negative integer offset — received NaN"],
        ])("lead() with %s is refused by its own guard", (_label, offset, phrase) => {
            expect(captureQueryBuildError(() => lead(users.email, offset)).message).toContain(phrase);
        });

        test("ntile() binds its bucket count and is never-null — every row lands in a bucket", () => {
            const bucketed = ntile(4).over({ orderBy: [users.id.asc()] });

            expect(bucketed.node).toMatchObject({ kind: "window_function", name: "ntile", arguments: [{ kind: "bind", value: 4 }] });
            expect(bucketed.isNeverNull).toBe(true);
            expect(bucketed.family).toBe(ColumnFamily.Numeric);
        });

        test.each([
            ["zero", 0],
            ["a negative count", -2],
            ["a fraction", 2.5],
        ])("ntile() with %s buckets is refused", (_label, buckets) => {
            const error = captureQueryBuildError(() => ntile(buckets));

            expect(error.message).toContain("ntile() needs a positive integer bucket count — received");
            expect(error.message).toContain(String(buckets));
        });
    });
});
