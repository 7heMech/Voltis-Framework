import { describe, expect, test } from "bun:test";

import { DatabaseValueDomain } from "@voltis/modules/Database/Sql/DatabaseValueDomain";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { LocalDate } from "@voltis/modules/DateTime/LocalDate";
import { LocalDateTime } from "@voltis/modules/DateTime/LocalDateTime";
import { LocalTime } from "@voltis/modules/DateTime/LocalTime";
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

describe("DatabaseValueDomain — the runtime judge every bind boundary consults", () => {
    /**
     * The runtime twin of the type union above. It judges KIND, never
     * content: a lone surrogate is a perfectly good string here, and
     * what the wire makes of it is the server's business.
     */

    describe("what it accepts", () => {
        test.each([
            ["a string", "x"],
            ["an empty string", ""],
            ["a number", 1],
            ["NaN", Number.NaN],
            ["a bigint", 1n],
            ["a boolean", true],
            ["null", null],
            ["bytes", new Uint8Array([1])],
            ["a Date", new Date(0)],
            ["an Instant", Instant.fromEpochMilliseconds(0)],
            ["a LocalDate", LocalDate.of(2026, 1, 1)],
            ["a LocalDateTime", LocalDateTime.of(2026, 1, 1, 0, 0, 0, 0)],
            ["a LocalTime", LocalTime.of(0, 0, 0, 0)],
            ["an empty array", []],
            ["a nested array", [[1], [2]]],
            ["an array holding null", [1, null]],
            ["a plain object", { a: 1 }],
            ["a string holding an astral emoji — a whole surrogate pair", "smile \u{1F642}"],
        ])("%s is a database value", (_label, value) => {
            expect(DatabaseValueDomain.isValue(value)).toBe(true);
        });

        test("a null-prototype object is a plain document too", () => {
            expect(DatabaseValueDomain.isValue(Object.create(null))).toBe(true);
        });
    });

    describe("what it refuses", () => {
        test.each([
            ["undefined", undefined],
            ["a promise", Promise.resolve(1)],
            ["a function", (): void => undefined],
            ["a symbol", Symbol("s")],
            ["a class instance", new Map()],
            ["an array holding undefined", [1, undefined]],
            ["an array holding a promise", [Promise.resolve(1)]],
        ])("%s is not a database value", (_label, value) => {
            expect(DatabaseValueDomain.isValue(value)).toBe(false);
        });

        test.each([
            ["a lone high surrogate", "\uD800"],
            ["a lone low surrogate mid-string", "a\uDC00b"],
            ["a pair in the wrong order", "\uDC00\uD800"],
            ["an emoji cut in half at the end", "cut \uD83D"],
            ["an array holding one", ["ok", "\uDFFF"]],
            ["a nested array holding one", [["ok"], ["\uD800"]]],
        ])("Regression: %s is not a database value — UTF-8 cannot carry it, and the driver sent it a byte short", (_label, value) => {
            expect(DatabaseValueDomain.isValue(value)).toBe(false);
            expect(DatabaseValueDomain.holdsUnencodableText(value)).toBe(true);
        });

        test("an object carrying a toPostgres() hook is still a class instance, not a document", () => {
            class Coordinate
            {
                public toPostgres(): string
                {
                    return "(1,2)";
                }
            }

            expect(DatabaseValueDomain.isValue(new Coordinate())).toBe(false);
        });
    });

    describe("isValueList()", () => {
        test("accepts a list every element of which is a value, empty included", () => {
            expect(DatabaseValueDomain.isValueList([])).toBe(true);
            expect(DatabaseValueDomain.isValueList([1, "a", null])).toBe(true);
        });

        test("refuses a list holding one non-value", () => {
            expect(DatabaseValueDomain.isValueList([1, undefined])).toBe(false);
        });
    });

    describe("the sentence a refusal composes", () => {
        test.each([
            ["undefined", undefined, "undefined", "use null for SQL NULL"],
            ["a promise", Promise.resolve(1), "a Promise", "await it before binding"],
            ["an array holding a non-value", [undefined], "an array holding a non-value element", "a bind takes a primitive"],
            ["a class instance", new Map(), "an instance of a class", "would reach the driver serialised as a JSON document"],
        ])("%s describes itself as %p with its own remedy", (_label, value, description, remedy) => {
            expect(DatabaseValueDomain.describe(value)).toBe(description);
            expect(DatabaseValueDomain.remedy(value)).toContain(remedy);
            expect(DatabaseValueDomain.refusal(value)).toBe(`${DatabaseValueDomain.describe(value)} is not a database value — ${DatabaseValueDomain.remedy(value)}`);
        });

        test("a bare primitive of the wrong kind names its typeof", () => {
            expect(DatabaseValueDomain.describe(Symbol("s"))).toBe("a symbol");
        });

        test("text holding a lone surrogate names the problem and both remedies, and never echoes the text", () => {
            const secretWithSurrogate = "sk_live_SENTINEL\uD800";

            expect(DatabaseValueDomain.describe(secretWithSurrogate)).toBe("a string holding a lone surrogate");
            expect(DatabaseValueDomain.describe(["ok", secretWithSurrogate])).toBe("an array holding a string with a lone surrogate");
            expect(DatabaseValueDomain.remedy(secretWithSurrogate)).toContain("has no UTF-8 form");
            expect(DatabaseValueDomain.remedy(secretWithSurrogate)).toContain("isWellFormed()");
            expect(DatabaseValueDomain.remedy(secretWithSurrogate)).toContain("toWellFormed()");
            expect(DatabaseValueDomain.refusal(secretWithSurrogate)).not.toContain("SENTINEL");
        });
    });

    describe("holdsUnencodableText()", () => {
        test("is false for well-formed text of every shape — whole pairs, joined sequences, combining marks, the empty string", () => {
            for (const value of ["", "plain", "\u{1F642}", "\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}", "cafe\u{301}", ["\u{1F44D}\u{1F3FD}"]])
            {
                expect(DatabaseValueDomain.holdsUnencodableText(value)).toBe(false);
            }
        });

        test("is false for a JSON document holding one — serialising it escapes the surrogate, so the document is sendable", () => {
            const document = { note: "a\uD800b" };

            expect(DatabaseValueDomain.holdsUnencodableText(document)).toBe(false);
            expect(DatabaseValueDomain.isValue(document)).toBe(true);
            expect(JSON.stringify(document)).toBe("{\"note\":\"a\\ud800b\"}");
        });

        test("is false for every non-text value", () => {
            for (const value of [1, 1n, true, null, new Uint8Array([0xED, 0xA0, 0x80])])
            {
                expect(DatabaseValueDomain.holdsUnencodableText(value)).toBe(false);
            }
        });
    });
});
