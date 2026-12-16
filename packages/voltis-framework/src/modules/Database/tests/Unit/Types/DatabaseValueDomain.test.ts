import { describe, expect, test } from "bun:test";

import { DatabaseValueDomain } from "#voltis/modules/Database/Sql/DatabaseValueDomain";
import { Instant } from "#voltis/modules/DateTime/Instant";
import { LocalDate } from "#voltis/modules/DateTime/LocalDate";
import { LocalDateTime } from "#voltis/modules/DateTime/LocalDateTime";
import { LocalTime } from "#voltis/modules/DateTime/LocalTime";
import { PendingQuery } from "#voltis/modules/Database/Sql/PendingQuery";
import { PostgresDialect } from "#voltis/modules/Database/Sql/PostgresDialect";
import { SqlFragment } from "#voltis/modules/Database/Sql/SqlFragment";
import { TaggedSqlCompiler } from "#voltis/modules/Database/Sql/TaggedSqlCompiler";
import type { DatabaseRow } from "#voltis/modules/Database/Types/DatabaseRow";
import type { DatabaseValue } from "#voltis/modules/Database/Types/DatabaseValue";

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
     * The runtime twin of the type union above. It judges a value's
     * kind, and of its content only its text: a string must be
     * well-formed UTF-16 wherever it sits, alone, in an array or in a
     * JSON document, since a lone surrogate has no UTF-8 form.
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
            expect(DatabaseValueDomain.holdsUnstorableText(value)).toBe(true);
        });

        test.each([
            ["a NUL alone", "\u0000"],
            ["a NUL mid-string", "a\u0000b"],
            ["a NUL at the end", "trailing \u0000"],
            ["an array holding one", ["ok", "a\u0000b"]],
            ["a nested array holding one", [["ok"], ["\u0000"]]],
            ["a JSON document holding one as a value", { note: "a\u0000b" }],
            ["a JSON document holding one as a key", { ["a\u0000"]: "fine" }],
            ["a JSON document holding one deep inside", { outer: { notes: ["ok", "\u0000"] } }],
        ])("Regression: %s is not a database value — the server refuses a NUL in text and in a JSON document", (_label, value) => {
            expect(DatabaseValueDomain.isValue(value)).toBe(false);
            expect(DatabaseValueDomain.holdsUnstorableText(value)).toBe(true);
        });

        test.each([
            ["bytes holding a zero byte", new Uint8Array([0x61, 0x00, 0x62])],
            ["text holding every other control character", "\u0001\u0009\u001F\u007F"],
            ["text holding the escape a NUL is written as, as plain characters", "\\u0000"],
        ])("%s is a database value: only the NUL character itself is refused", (_label, value) => {
            expect(DatabaseValueDomain.isValue(value)).toBe(true);
            expect(DatabaseValueDomain.holdsUnstorableText(value)).toBe(false);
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
            expect(DatabaseValueDomain.describe({ note: secretWithSurrogate })).toBe("a JSON document holding a string with a lone surrogate");
            expect(DatabaseValueDomain.remedy(secretWithSurrogate)).toContain("has no UTF-8 form");
            expect(DatabaseValueDomain.remedy(secretWithSurrogate)).toContain("isWellFormed()");
            expect(DatabaseValueDomain.remedy(secretWithSurrogate)).toContain("toWellFormed()");
            expect(DatabaseValueDomain.refusal(secretWithSurrogate)).not.toContain("SENTINEL");
        });
    });

    describe("the sentence a refusal of a NUL composes", () => {
        test("text holding a NUL names it and the bytes remedy, and never echoes the text", () => {
            const secretWithNul = "sk_live_SENTINEL\u0000";

            expect(DatabaseValueDomain.describe(secretWithNul)).toBe("a string holding a NUL character");
            expect(DatabaseValueDomain.describe(["ok", secretWithNul])).toBe("an array holding a string with a NUL character");
            expect(DatabaseValueDomain.describe({ note: secretWithNul })).toBe("a JSON document holding a string with a NUL character");
            expect(DatabaseValueDomain.remedy(secretWithNul)).toContain("PostgreSQL stores no NUL character (U+0000)");
            expect(DatabaseValueDomain.remedy(secretWithNul)).toContain("bind the value as bytes (a Uint8Array)");
            expect(DatabaseValueDomain.refusal(secretWithNul)).not.toContain("SENTINEL");
        });

        test("text holding both a lone surrogate and a NUL is named for the lone surrogate, which is checked first", () => {
            expect(DatabaseValueDomain.describe("a\u0000b\uD800")).toBe("a string holding a lone surrogate");
            expect(DatabaseValueDomain.describe({ first: "a\u0000", second: "\uD800" })).toBe("a JSON document holding a string with a NUL character");
        });

        test("a class instance holding a NUL is named as a class instance, the reason it is refused", () => {
            class Wrapped
            {
                public readonly note = "\u0000";
            }

            expect(DatabaseValueDomain.describe(new Wrapped())).toBe("an instance of a class");
        });
    });

    describe("holdsUnstorableText()", () => {
        test("is false for well-formed text of every shape — whole pairs, joined sequences, combining marks, the empty string", () => {
            for (const value of ["", "plain", "\u{1F642}", "\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}", "cafe\u{301}", ["\u{1F44D}\u{1F3FD}"]])
            {
                expect(DatabaseValueDomain.holdsUnstorableText(value)).toBe(false);
            }
        });

        test.each([
            ["a value", { note: "a\uD800b" }],
            ["a key", { ["a\uDC00"]: "fine" }],
            ["a value nested in a document", { outer: { inner: { note: "cut \uD83D" } } }],
            ["an element of an array in a document", { notes: ["ok", "\uDFFF"] }],
            ["a value in a document in an array", [{ note: "fine" }, { note: "\uD800" }]],
            ["a value in a document with no prototype", Object.assign(Object.create(null) as Record<string, unknown>, { note: "\uD800" })],
        ])("is true for a JSON document holding one as %s, which serialising would write as an unpaired escape jsonb refuses", (_label, value) => {
            expect(DatabaseValueDomain.holdsUnstorableText(value)).toBe(true);
            expect(DatabaseValueDomain.isValue(value)).toBe(false);
        });

        test("serialising such a document writes the surrogate as an unpaired escape, the form the server refuses", () => {
            expect(JSON.stringify({ note: "a\uD800b" })).toBe("{\"note\":\"a\\ud800b\"}");
        });

        test("is false for a document of well-formed text, whose pairs, joined sequences and marks serialise as they are", () => {
            const document = { "\u{1F642}": "smile \u{1F642}", family: ["\u{1F468}\u{200D}\u{1F469}"], nested: { mark: "cafe\u{301}" } };

            expect(DatabaseValueDomain.holdsUnstorableText(document)).toBe(false);
            expect(DatabaseValueDomain.isValue(document)).toBe(true);
        });

        test("ends on a document that refers back to itself, and finds a lone surrogate beside the cycle", () => {
            const cyclic: Record<string, unknown> = { note: "fine" };
            cyclic["self"] = cyclic;
            const cyclicWithSurrogate: Record<string, unknown> = { self: null, note: "\uD800" };
            cyclicWithSurrogate["self"] = cyclicWithSurrogate;

            expect(DatabaseValueDomain.holdsUnstorableText(cyclic)).toBe(false);
            expect(DatabaseValueDomain.holdsUnstorableText(cyclicWithSurrogate)).toBe(true);
        });

        test("walks a part two keys share once, and finds a lone surrogate in it under either", () => {
            const shared = { note: "\uD800" };

            expect(DatabaseValueDomain.holdsUnstorableText({ first: shared, second: shared })).toBe(true);
            expect(DatabaseValueDomain.holdsUnstorableText({ first: { note: "fine" }, second: { note: "fine" } })).toBe(false);
        });

        test("walks a class instance inside a document by its own fields, as serialising does, and leaves one with toJSON() and bytes unwalked", () => {
            class Wrapped
            {
                public readonly note = "\uD800";
            }

            class SelfWriting
            {
                public readonly note = "\uD800";

                public toJSON(): string
                {
                    return "written as itself";
                }
            }

            expect(DatabaseValueDomain.holdsUnstorableText({ wrapped: new Wrapped() })).toBe(true);
            expect(DatabaseValueDomain.isValue({ wrapped: new Wrapped() })).toBe(false);
            expect(DatabaseValueDomain.holdsUnstorableText({ at: new Date(0), written: new SelfWriting(), bytes: new Uint8Array([0xED, 0xA0, 0x80]) })).toBe(false);
            expect(JSON.stringify({ written: new SelfWriting() })).toBe("{\"written\":\"written as itself\"}");
        });

        test("names a class instance holding one as a class instance, the reason it is refused, never as a document", () => {
            class Wrapped
            {
                public readonly note = "\uD800";
            }

            expect(DatabaseValueDomain.describe(new Wrapped())).toBe("an instance of a class");
            expect(DatabaseValueDomain.remedy(new Wrapped())).toContain("another class instance would reach the driver serialised as a JSON document");
        });

        test("is false for every non-text value", () => {
            for (const value of [1, 1n, true, null, new Uint8Array([0xED, 0xA0, 0x80])])
            {
                expect(DatabaseValueDomain.holdsUnstorableText(value)).toBe(false);
            }
        });
    });
});
