import { describe, expect, test } from "bun:test";

import { AmbiguousColumnError } from "@voltis/modules/Database/Errors/AmbiguousColumnError";
import { EmptyResultError } from "@voltis/modules/Database/Errors/EmptyResultError";
import { PendingQuery } from "@voltis/modules/Database/Sql/PendingQuery";
import { PostgresDialect } from "@voltis/modules/Database/Sql/PostgresDialect";
import { SqlCompilationError } from "@voltis/modules/Database/Errors/SqlCompilationError";
import { SqlFragment } from "@voltis/modules/Database/Sql/SqlFragment";
import { TaggedSqlCompiler } from "@voltis/modules/Database/Sql/TaggedSqlCompiler";
import type { DriverQueryResult } from "@voltis/modules/Database/Types/DriverQueryResult";
import type { QueryExecutor } from "@voltis/modules/Database/Types/QueryExecutor";
import type { SqlInterpolation } from "@voltis/modules/Database/Types/SqlInterpolation";

const compiler = new TaggedSqlCompiler(new PostgresDialect());

function fragmentOf(strings: TemplateStringsArray, ...values: SqlInterpolation[]): SqlFragment
{
    return new SqlFragment(strings, values);
}

/** An executor that counts its calls and resolves a fixed result. */
function countingExecutor(
    result: Omit<DriverQueryResult, "columnNames"> & { readonly columnNames?: readonly string[] }
): { executor: QueryExecutor; callCount: () => number }
{
    // Omitted columnNames derive from the first row's keys in
    // authoring order — cases probing column ORDER pass them
    // explicitly, exactly as the fake driver's scripting requires.
    const completedResult: DriverQueryResult = {
        rows: result.rows,
        affectedCount: result.affectedCount,
        columnNames: result.columnNames ?? (result.rows.length > 0 ? Object.keys(result.rows[0]) : []),
    };
    let calls = 0;

    return {
        executor: (): Promise<DriverQueryResult> =>
        {
            calls += 1;

            return Promise.resolve(completedResult);
        },
        callCount: (): number => calls,
    };
}

/** An executor that counts its calls and rejects with the given error. */
function rejectingExecutor(error: Error): { executor: QueryExecutor; callCount: () => number }
{
    let calls = 0;

    return {
        executor: (): Promise<DriverQueryResult> =>
        {
            calls += 1;

            return Promise.reject(error);
        },
        callCount: (): number => calls,
    };
}

/** Awaits an expected rejection and hands the reason back for pinning. */
async function captureRejection(consume: () => Promise<unknown>): Promise<unknown>
{
    try
    {
        await consume();
    }
    catch (thrown)
    {
        return thrown;
    }

    throw new Error("expected the consumption to reject, but it resolved");
}

const TWO_ROW_RESULT: DriverQueryResult = {
    rows: [
        { id: 1, name: "Ada" },
        { id: 2, name: "Grace" },
    ],
    affectedCount: 2,
    columnNames: ["id", "name"],
};

describe("PendingQuery", () => {
    describe("laziness — nothing executes until a consumer asks", () => {
        test("construction, toStatement() and toFragment() never touch the executor", () => {
            const { executor, callCount } = countingExecutor(TWO_ROW_RESULT);
            const query = new PendingQuery(fragmentOf`select * from t where id = ${1}`, compiler, executor);

            const statement = query.toStatement();
            query.toFragment();

            expect(statement.text).toBe("select * from t where id = $1");
            expect(statement.parameters).toEqual([1]);
            expect(callCount()).toBe(0);
        });

        test("toStatement() recompiles per call — inspection is repeatable and shares no memo with execution", () => {
            const { executor, callCount } = countingExecutor(TWO_ROW_RESULT);
            const query = new PendingQuery(fragmentOf`select ${1}`, compiler, executor);

            const firstStatement = query.toStatement();
            const secondStatement = query.toStatement();

            expect(secondStatement).toEqual(firstStatement);
            expect(secondStatement).not.toBe(firstStatement);
            expect(callCount()).toBe(0);
        });
    });

    describe("single-flight — one execution feeds every consumption", () => {
        test("awaiting the handle plus first(), value() and affected() concurrently executes exactly once", async () => {
            const { executor, callCount } = countingExecutor(TWO_ROW_RESULT);
            const query = new PendingQuery(fragmentOf`select * from users`, compiler, executor);

            const [rows, firstRow, firstValue, affectedCount] = await Promise.all([
                query,
                query.first(),
                query.value(),
                query.affected(),
            ]);

            expect(callCount()).toBe(1);
            expect(rows).toEqual(TWO_ROW_RESULT.rows);
            expect(firstRow).toEqual({ id: 1, name: "Ada" });
            expect(firstValue).toBe(1);
            expect(affectedCount).toBe(2);
        });

        test("sequential awaits share the memoised outcome — the second await re-runs nothing", async () => {
            const { executor, callCount } = countingExecutor(TWO_ROW_RESULT);
            const query = new PendingQuery(fragmentOf`select * from users`, compiler, executor);

            const firstRows = await query;
            const secondRows = await query;

            expect(callCount()).toBe(1);
            expect(secondRows).toEqual(firstRows);
        });

        test("a rejection is memoised too — the same error instance surfaces on every consumption, the executor never re-runs", async () => {
            // The invariant that matters most for writes: a failed
            // insert must never be silently retried by a second await.
            const executionFailure = new Error("duplicate key");
            const { executor, callCount } = rejectingExecutor(executionFailure);
            const query = new PendingQuery(fragmentOf`insert into t values (${1})`, compiler, executor);

            const firstReason = await captureRejection(() => Promise.resolve(query));
            const secondReason = await captureRejection(() => query.first());

            expect(firstReason).toBe(executionFailure);
            expect(secondReason).toBe(executionFailure);
            expect(callCount()).toBe(1);
        });
    });

    describe("thenable honesty", () => {
        test("Promise.resolve() unwraps the handle to its rows", async () => {
            const { executor } = countingExecutor(TWO_ROW_RESULT);
            const query = new PendingQuery(fragmentOf`select * from users`, compiler, executor);

            const rows = await Promise.resolve(query);

            expect(rows).toEqual(TWO_ROW_RESULT.rows);
        });

        test("then(undefined, onRejected) routes a failure into the rejection callback", async () => {
            const executionFailure = new Error("boom");
            const { executor } = rejectingExecutor(executionFailure);
            const query = new PendingQuery(fragmentOf`select 1`, compiler, executor);

            const observedReason = await query.then(undefined, (reason) => reason);

            expect(observedReason).toBe(executionFailure);
        });
    });

    describe("first()", () => {
        test("yields the first row when rows exist", async () => {
            const { executor } = countingExecutor(TWO_ROW_RESULT);
            const query = new PendingQuery(fragmentOf`select * from users`, compiler, executor);

            expect(await query.first()).toEqual({ id: 1, name: "Ada" });
        });

        test("yields null over zero rows — absent is null, never undefined and never a throw", async () => {
            const { executor } = countingExecutor({ rows: [], affectedCount: null });
            const query = new PendingQuery(fragmentOf`select id from empty`, compiler, executor);

            expect(await query.first()).toBe(null);
        });
    });

    describe("value()", () => {
        test("yields the first column of the first row", async () => {
            const { executor } = countingExecutor({ rows: [{ count: "5" }], affectedCount: null });
            const query = new PendingQuery(fragmentOf`select count(*) from users`, compiler, executor);

            expect(await query.value()).toBe("5");
        });

        test("with several columns the FIRST one wins", async () => {
            const { executor } = countingExecutor({ rows: [{ a: 1, b: 2 }], affectedCount: null });
            const query = new PendingQuery(fragmentOf`select a, b from t`, compiler, executor);

            expect(await query.value()).toBe(1);
        });

        test("'first' means the statement's OWN projection order — integer-like column names never reorder it", async () => {
            // Regression: Object.values enumerates integer-like keys
            // ascending, so `select "2024", "2023"` used to yield the
            // 2023 cell. The driver-reported columnNames carry the real
            // projection order, and value() reads by the first name.
            const { executor } = countingExecutor({
                rows: [{ "2024": 100, "2023": 90 }],
                affectedCount: null,
                columnNames: ["2024", "2023"],
            });
            const query = new PendingQuery(fragmentOf`select year_2024, year_2023 from totals`, compiler, executor);

            expect(await query.value()).toBe(100);
        });

        test("a first column whose name RECURS in the projection is refused with AmbiguousColumnError — never answered with the wrong cell", async () => {
            // `select a.id, b.id` materialises ONE `id` key holding
            // b's value; answering with it would deliver the second
            // column while promising the first. The collapsed cell is
            // unrecoverable, so the read refuses.
            const { executor } = countingExecutor({
                rows: [{ id: 2 }],
                affectedCount: null,
                columnNames: ["id", "id"],
            });
            const query = new PendingQuery(fragmentOf`select author_id, book_id from t`, compiler, executor);

            const reason = await captureRejection(() => query.value());

            expect(reason).toBeInstanceOf(AmbiguousColumnError);
            expect((reason as AmbiguousColumnError).columnName).toBe("id");
            expect((reason as AmbiguousColumnError).sql).toBe("select author_id, book_id from t");
        });

        test("duplicate names ELSEWHERE in the projection never trip the guard — only the first column's name must be unique", async () => {
            // The promise covers one cell: the first column. When ITS
            // name is unique, the read is exact regardless of what
            // collapses further right.
            const { executor } = countingExecutor({
                rows: [{ note: "the true first cell", id: 2 }],
                affectedCount: null,
                columnNames: ["note", "id", "id"],
            });
            const query = new PendingQuery(fragmentOf`select note, author_id, book_id from t`, compiler, executor);

            expect(await query.value()).toBe("the true first cell");
        });

        test("a genuinely NULL first column comes back as null — distinct from the zero-rows failure", async () => {
            const { executor } = countingExecutor({ rows: [{ note: null }], affectedCount: null });
            const query = new PendingQuery(fragmentOf`select note from t`, compiler, executor);

            expect(await query.value()).toBe(null);
        });

        test("zero rows reject with EmptyResultError carrying the compiled statement text", async () => {
            const { executor } = countingExecutor({ rows: [], affectedCount: null });
            const query = new PendingQuery(fragmentOf`select id from empty where x = ${1}`, compiler, executor);

            const reason = await captureRejection(() => query.value());

            expect(reason).toBeInstanceOf(EmptyResultError);
            expect((reason as EmptyResultError).sql).toBe("select id from empty where x = $1");
            expect((reason as EmptyResultError).message).toContain("produced none");
        });

        test("a ZERO-COLUMN row rejects with EmptyResultError too — there is no value to yield, not an undefined to leak", async () => {
            // Removing the zero-column guard would resolve undefined
            // here; the rejection is the behaviour under test.
            const { executor } = countingExecutor({ rows: [{}], affectedCount: null });
            const query = new PendingQuery(fragmentOf`select from t`, compiler, executor);

            const reason = await captureRejection(() => query.value());

            expect(reason).toBeInstanceOf(EmptyResultError);
        });
    });

    describe("affected()", () => {
        test("passes the server-reported count through", async () => {
            const { executor } = countingExecutor(TWO_ROW_RESULT);
            const query = new PendingQuery(fragmentOf`update t set a = ${1}`, compiler, executor);

            expect(await query.affected()).toBe(2);
        });

        test("a genuine zero stays 0 and an unreported count stays null — the two answers never collapse", async () => {
            const zeroExecutor = countingExecutor({ rows: [], affectedCount: 0 });
            const nullExecutor = countingExecutor({ rows: [], affectedCount: null });

            const zeroAffected = await new PendingQuery(fragmentOf`delete from t`, compiler, zeroExecutor.executor)
                .affected();
            const nullAffected = await new PendingQuery(fragmentOf`create index i on t (a)`, compiler, nullExecutor.executor)
                .affected();

            expect(zeroAffected).toBe(0);
            expect(nullAffected).toBe(null);
        });
    });

    describe("compilation failures at consumption", () => {
        test("consuming a handle whose fragment cannot compile rejects asynchronously — a thenable must never throw from then()", async () => {
            const { executor, callCount } = countingExecutor(TWO_ROW_RESULT);
            const brokenValues = [undefined] as unknown as SqlInterpolation[];
            const query = new PendingQuery(new SqlFragment(["select ", ""], brokenValues), compiler, executor);

            let threwSynchronously = false;
            let consumption: Promise<unknown> | null = null;

            try
            {
                consumption = query.first();
            }
            catch
            {
                threwSynchronously = true;
            }

            expect(threwSynchronously).toBe(false);

            const reason = await captureRejection(() => consumption as Promise<unknown>);

            expect(reason).toBeInstanceOf(SqlCompilationError);
            expect(callCount()).toBe(0);
        });

        test("the compile failure memoises like any other outcome — the same error instance on the next consumption", async () => {
            const { executor } = countingExecutor(TWO_ROW_RESULT);
            const brokenValues = [undefined] as unknown as SqlInterpolation[];
            const query = new PendingQuery(new SqlFragment(["select ", ""], brokenValues), compiler, executor);

            const firstReason = await captureRejection(() => Promise.resolve(query));
            const secondReason = await captureRejection(() => query.affected());

            expect(firstReason).toBe(secondReason);
        });
    });
});
