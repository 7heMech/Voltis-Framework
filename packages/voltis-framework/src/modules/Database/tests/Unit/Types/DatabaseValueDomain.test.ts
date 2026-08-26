import { describe, expect, test } from "bun:test";

import { PendingQuery } from "@voltis/modules/Database/Sql/PendingQuery";
import { PostgresDialect } from "@voltis/modules/Database/Sql/PostgresDialect";
import { SqlFragment } from "@voltis/modules/Database/Sql/SqlFragment";
import { TaggedSqlCompiler } from "@voltis/modules/Database/Sql/TaggedSqlCompiler";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";

/**
 * Compile-time pins over the `DatabaseValue` domain. The
 * `@ts-expect-error` directives are load-bearing both ways: widening
 * the union makes a directive unused and the typecheck fails;
 * narrowing it breaks the accepted-shape assignments below. Runtime
 * assertions keep each probe an executable test rather than dead
 * declarations.
 */

type UserRowAlias = { id: number };

// Interfaces receive no implicit index signature — the documented
// reason userland row types are written as type aliases.
interface UserRowInterface
{
    id: number;
}

describe("DatabaseValue domain", () => {
    describe("accepted shapes — every value that can cross the SQL boundary", () => {
        test("all seven scalar and binary forms are assignable", () => {
            const text: DatabaseValue = "plain";
            const count: DatabaseValue = 42;
            const preciseCount: DatabaseValue = 9_007_199_254_740_993n;
            const flag: DatabaseValue = true;
            const absent: DatabaseValue = null;
            const capturedAt: DatabaseValue = new Date("2026-08-21T12:00:00.000Z");
            const payload: DatabaseValue = new Uint8Array([1, 2, 3]);

            expect(typeof text).toBe("string");
            expect(typeof count).toBe("number");
            expect(typeof preciseCount).toBe("bigint");
            expect(typeof flag).toBe("boolean");
            expect(absent).toBe(null);
            expect(capturedAt).toBeInstanceOf(Date);
            expect(payload).toBeInstanceOf(Uint8Array);
        });

        test("arrays and plain objects nest recursively — a jsonb-shaped tree is one value", () => {
            const flatList: DatabaseValue = [1, 2, 3];
            const readonlyList: DatabaseValue = [1, "two", null] as const;
            const jsonTree: DatabaseValue = {
                name: "Ada",
                tags: ["pioneer", "analyst"],
                meta: { active: true, scores: [1n, new Date(0)] },
            };

            expect(Array.isArray(flatList)).toBe(true);
            expect(Array.isArray(readonlyList)).toBe(true);
            expect(typeof jsonTree).toBe("object");
        });
    });

    describe("rejected shapes — bugs fail at compile time, never as silent NULLs", () => {
        test("undefined is deliberately outside the domain, at every depth", () => {
            // @ts-expect-error — an undefined parameter is a missing variable or a typo'd property, not a NULL.
            const rejectedTopLevel: DatabaseValue = undefined;

            // @ts-expect-error — an undefined array element is the same bug one level down.
            const rejectedInArray: DatabaseValue = [1, undefined];

            // @ts-expect-error — an undefined object member is the same bug one level down.
            const rejectedInObject: DatabaseValue = { a: undefined };

            expect(rejectedTopLevel).toBeUndefined();
            expect(rejectedInArray).toHaveLength(2);
            expect(rejectedInObject).toEqual({ a: undefined } as never);
        });

        test("values with no SQL representation are rejected", () => {
            // @ts-expect-error — a function cannot cross the SQL boundary.
            const rejectedFunction: DatabaseValue = (): number => 1;

            // @ts-expect-error — a symbol cannot cross the SQL boundary.
            const rejectedSymbol: DatabaseValue = Symbol("marker");

            expect(typeof rejectedFunction).toBe("function");
            expect(typeof rejectedSymbol).toBe("symbol");
        });
    });

    describe("the Row generic on PendingQuery is a typed lens, not validation", () => {
        test("rows come back untouched even when they contradict the lens — nothing checks the shape at runtime", async () => {
            const compiler = new TaggedSqlCompiler(new PostgresDialect());
            const mismatchedRows: readonly DatabaseRow[] = [{ name: "intact" }];
            const lensQuery = new PendingQuery<UserRowAlias>(
                new SqlFragment(["select id from users"], []),
                compiler,
                () => Promise.resolve({ rows: mismatchedRows, affectedCount: null, columnNames: [] })
            );

            const rows = await lensQuery;

            // Widening the lens back to the honest driver type shows
            // the untouched payload: the generic asserted a shape, and
            // asserting is ALL it did.
            expect(rows as readonly DatabaseRow[]).toEqual([{ name: "intact" }]);
        });

        test("type aliases satisfy the Row constraint; interfaces do not — the documented row-type style", () => {
            const aliasLens: PendingQuery<UserRowAlias> | null = null;

            // @ts-expect-error — an interface gets no implicit index signature, so it fails Row extends DatabaseRow.
            const interfaceLens: PendingQuery<UserRowInterface> | null = null;

            expect(aliasLens).toBe(null);
            expect(interfaceLens).toBe(null);
        });
    });
});
