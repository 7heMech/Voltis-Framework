import { describe, expect, test } from "bun:test";

import { FakeDatabase } from "@voltis/modules/Testing/Internal/Database/FakeDatabase";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { SqlCompilationError } from "@voltis/modules/Database/Errors/SqlCompilationError";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { teams, users } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";

/**
 * Regression: a string holding a lone surrogate — half of a UTF-16
 * pair, with no UTF-8 form — was bound and sent a byte short. `"a\uD800b"`
 * reached the server as "a" and U+FFFD with the "b" dropped, so the row
 * stored was not the text that had been validated; a trailing one
 * arrived as bytes the server refused mid-statement (22021), aborting
 * the caller's transaction.
 *
 * Every way a value reaches a statement now refuses one while the
 * statement is compiled, before any connection sees it: the builder's
 * operand funnel with `QueryBuildError`, the raw and tagged compilers
 * with `SqlCompilationError`, and — for the expressions that bind
 * without the funnel — the grammar's one bind site, with
 * `SqlCompilationError` too. A JSON document holding one, as a key or
 * a string at any depth, is refused the same ways: serialised, it would
 * reach the server as an unpaired `\ud800` escape, which a jsonb column
 * refuses mid-statement (22P02), aborting the caller's transaction too.
 * Well-formed text, emoji included, is never touched.
 */

ensureTestLoggerBootstrapped();

const LONE_SURROGATE_REFUSAL = "a string holding a lone surrogate, not a database value";
const DOCUMENT_REFUSAL = "a JSON document holding a string with a lone surrogate, not a database value";

type Harness = {
    readonly connection: DatabaseConnection;
    sentStatements(): readonly { readonly text: string; readonly parameters: readonly unknown[] }[];
};

function buildHarness(): Harness
{
    const database = FakeDatabase.create({
        fallbackApplicationName: "voltis-lone-surrogate-tests",
        defaultResult: { rows: [], affectedCount: 0, columnNames: [] },
    });

    return {
        connection: database.manager.connection(),
        sentStatements: () => database.statements().map((statement) => ({
            text: statement.text,
            parameters: statement.parameters,
        })),
    };
}

function captureBuildRefusal(buildQuery: () => unknown): QueryBuildError
{
    let refusal: unknown = null;

    try
    {
        buildQuery();
    }
    catch (thrown)
    {
        refusal = thrown;
    }

    expect(refusal).toBeInstanceOf(QueryBuildError);

    return refusal as QueryBuildError;
}

async function captureRejection(work: () => Promise<unknown>): Promise<unknown>
{
    try
    {
        await work();
    }
    catch (thrown)
    {
        return thrown;
    }

    throw new Error("expected the query to be refused, but it settled");
}

describe("lone surrogates are refused before any statement is sent", () => {
    describe("the builder's operand funnel — QueryBuildError, at the call", () => {
        test.each([
            ["a comparison", () => users.email.eq("a\uD800b")],
            ["an in() list", () => users.email.in(["ok", "\uDFFF"])],
            ["an insert", () => buildHarness().connection.insert(teams).values({ name: "a\uD800b" })],
            ["an update", () => buildHarness().connection.update(teams).set({ name: "cut \uD83D" }).where(teams.id.eq(1))],
        ])("%s", (_label, buildQuery) => {
            const refusal = captureBuildRefusal(buildQuery);

            expect(refusal.message).toContain("lone surrogate");
            expect(refusal.message).toContain("has no UTF-8 form");
        });
    });

    describe("raw SQL and tagged templates — SqlCompilationError, at compile", () => {
        test("a positional parameter is refused by its position", async () => {
            const harness = buildHarness();

            const refusal = await captureRejection(() => harness.connection.select("select $1::text as note", ["a\uD800b"]));

            expect(refusal).toBeInstanceOf(SqlCompilationError);
            expect((refusal as SqlCompilationError).message).toContain(`Positional parameter $1 is ${LONE_SURROGATE_REFUSAL}`);
            expect(harness.sentStatements()).toEqual([]);
        });

        test("a named parameter is refused by its name", async () => {
            const harness = buildHarness();

            const refusal = await captureRejection(() => harness.connection.select("select :note::text as note", { note: "\uD800" }));

            expect(refusal).toBeInstanceOf(SqlCompilationError);
            expect((refusal as SqlCompilationError).parameterName).toBe("note");
            expect(harness.sentStatements()).toEqual([]);
        });

        test("an array parameter holding one is refused as a whole", async () => {
            const harness = buildHarness();

            const refusal = await captureRejection(() => harness.connection.select("select $1::text[] as notes", [["ok", "\uD800"]]));

            expect((refusal as Error).message).toContain("Positional parameter $1 is an array holding a string with a lone surrogate");
            expect(harness.sentStatements()).toEqual([]);
        });

        test("a template interpolation is refused", async () => {
            const harness = buildHarness();

            const refusal = await captureRejection(async () => await harness.connection.sql`select ${"a\uD800b"}::text as note`);

            expect(refusal).toBeInstanceOf(SqlCompilationError);
            expect((refusal as SqlCompilationError).message).toContain(`A template interpolation is ${LONE_SURROGATE_REFUSAL}`);
            expect(harness.sentStatements()).toEqual([]);
        });
    });

    describe("binds the grammar emits without the funnel — SqlCompilationError, at compile", () => {
        test.each([
            ["full-text search text, bound after its configuration", () => users.search.matches("a\uD800b"), "$2 is a string holding a lone surrogate"],
            ["a JSON key", () => users.meta.hasKey("a\uD800"), "$1 is a string holding a lone surrogate"],
            ["a list of JSON keys", () => users.meta.hasAnyKey(["ok", "\uDFFF"]), "$1 is an array holding a string with a lone surrogate"],
        ])("%s is refused when the statement compiles, and nothing is sent", async (_label, buildCondition, positionedRefusal) => {
            const harness = buildHarness();
            const query = harness.connection.from(users).select(users.id).where(buildCondition());

            expect(() => query.toSql()).toThrow(SqlCompilationError);

            const refusal = await captureRejection(() => query.get());

            expect(refusal).toBeInstanceOf(SqlCompilationError);
            expect((refusal as Error).message).toContain(`Bound parameter ${positionedRefusal}, not a database value`);
            expect(harness.sentStatements()).toEqual([]);
        });
    });

    describe("a JSON document holding one, as a key or a string at any depth", () => {
        test.each([
            ["a jsonb column's value", () => buildHarness().connection.update(users).set({ meta: { age: 1, tags: ["ok", "\uD800"] } }).where(users.id.eq(1))],
            ["a jsonb column's key", () => buildHarness().connection.update(users).set({ meta: { ["a\uDC00"]: 1 } as never }).where(users.id.eq(1))],
            ["a json column's value", () => buildHarness().connection.update(users).set({ doc: { note: "cut \uD83D" } }).where(users.id.eq(1))],
            ["a document compared against", () => users.meta.contains({ tags: ["\uDFFF"] })],
        ])("is refused at the call when the builder binds it as %s", (_label, buildQuery) => {
            const refusal = captureBuildRefusal(buildQuery);

            expect(refusal.message).toContain("a JSON document holding a string with a lone surrogate");
            expect(refusal.message).toContain("has no UTF-8 form");
        });

        test("an encrypted jsonb column's document is refused before it is encrypted or sent", async () => {
            const harness = buildHarness();

            const refusal = await captureRejection(async () =>
                await harness.connection.update(users).set({ profile: { bio: "a\uD800b" } }).where(users.id.eq(1)).execute()
            );

            expect((refusal as Error).message).toContain(DOCUMENT_REFUSAL);
            expect(harness.sentStatements()).toEqual([]);
        });

        test.each([
            ["a positional parameter", (connection: DatabaseConnection) => connection.select("select $1::jsonb as doc", [{ note: "\uD800" }]), "Positional parameter $1 is"],
            ["a named parameter", (connection: DatabaseConnection) => connection.select("select :doc::jsonb as doc", { doc: { nested: { note: "\uD800" } } }), "Named parameter :doc is"],
            ["a template interpolation", async (connection: DatabaseConnection) => await connection.sql`select ${{ note: "\uD800" }}::jsonb as doc`, "A template interpolation is"],
        ])("is refused when raw SQL binds it as %s, and nothing is sent", async (_label, runQuery, positionedRefusal) => {
            const harness = buildHarness();

            const refusal = await captureRejection(async () => await runQuery(harness.connection));

            expect(refusal).toBeInstanceOf(SqlCompilationError);
            expect((refusal as Error).message).toContain(`${positionedRefusal} ${DOCUMENT_REFUSAL}`);
            expect(harness.sentStatements()).toEqual([]);
        });

        test("a document of well-formed text is sent as its JSON, emoji in its keys and values", async () => {
            const harness = buildHarness();
            const document = { "\u{1F642}": "smile \u{1F642}", tags: ["family \u{1F468}\u{200D}\u{1F469}"] };

            await harness.connection.update(users).set({ meta: document as never }).where(users.id.eq(1)).execute();

            expect(harness.sentStatements().map((statement) => statement.parameters[0])).toEqual([JSON.stringify(document)]);
        });
    });

    describe("inside a transaction", () => {
        test("a refused bind, a document's among them, never reaches the session, so the transaction is not aborted and still commits", async () => {
            const harness = buildHarness();

            const refusal = await harness.connection.transaction(async (transaction) =>
            {
                const refusedSearch = await captureRejection(() => transaction.from(users).select(users.id).where(users.search.matches("a\uD800b")).get());
                const refusedDocument = await captureRejection(() => transaction.select("select $1::jsonb as doc", [{ note: "\uD800" }]));

                await transaction.insert(teams).values({ name: "kept" }).execute();

                return [refusedSearch, refusedDocument];
            });

            expect(refusal.map((refused) => refused instanceof SqlCompilationError)).toEqual([true, true]);
            expect(harness.sentStatements().map((statement) => statement.text)).toEqual([
                "begin",
                "insert into \"teams\" (\"name\") values ($1)",
                "commit",
            ]);
        });
    });

    describe("well-formed text is sent exactly as given", () => {
        test("whole pairs, joined sequences, skin tones and combining marks pass every entry point untouched", async () => {
            const harness = buildHarness();
            const wellFormedTexts = [
                "smile \u{1F642}",
                "family \u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}",
                "thumbs \u{1F44D}\u{1F3FD}",
                "cafe\u{301}",
                "",
            ];

            for (const text of wellFormedTexts)
            {
                const sentBefore = harness.sentStatements().length;

                await harness.connection.from(users).select(users.id).where(users.email.eq(text)).get();
                await harness.connection.select("select $1::text as note", [text]);
                await harness.connection.sql`select ${text}::text as note`;
                await harness.connection.from(users).select(users.id).where(users.search.matches(text)).get();

                const sentForText = harness.sentStatements().slice(sentBefore);

                expect(sentForText).toHaveLength(4);

                for (const statement of sentForText)
                {
                    expect(statement.parameters).toContain(text);
                }
            }
        });
    });
});
