import { describe, expect, test } from "bun:test";

import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import { DatabaseRequestState } from "@voltis/modules/Database/Internal/DatabaseRequestState";
import { FakeDriver } from "@voltis/modules/Testing/Internal/Database/FakeDriver";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { SqlCompilationError } from "@voltis/modules/Database/Errors/SqlCompilationError";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { makePaginationSettings } from "@voltis/modules/Testing/Internal/Pagination/PaginationTestServices";
import { teams, users } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import type { FakeDriverConnection } from "@voltis/modules/Testing/Internal/Database/FakeDriverConnection";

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
 * `SqlCompilationError` too. Well-formed text, emoji included, is
 * never touched.
 */

ensureTestLoggerBootstrapped();

const LONE_SURROGATE_REFUSAL = "a string holding a lone surrogate, not a database value";

type Harness = {
    readonly connection: DatabaseConnection;
    sentStatements(): readonly { readonly text: string; readonly parameters: readonly unknown[] }[];
};

function buildHarness(): Harness
{
    const openedConnections: FakeDriverConnection[] = [];
    const driver = new FakeDriver({
        configureNewConnection: (fakeConnection) =>
        {
            fakeConnection.scriptDefaultResult({ rows: [], affectedCount: 0, columnNames: [] });
            openedConnections.push(fakeConnection);
        },
    });
    const container = createTestServiceContainer();

    container.registerFrameworkRequestScopedFactory(DatabaseRequestState, () => new DatabaseRequestState(), "DatabaseRequestState");

    const manager = new DatabaseManager(
        {
            default: "primary",
            bootCheck: "off",
            connections: { primary: { driver: "postgres", host: "primary.internal", database: "app_db", username: "app_user" } },
        },
        container,
        "voltis-lone-surrogate-tests",
        driver,
        makePaginationSettings()
    );

    return {
        connection: manager.connection(),
        sentStatements: () => openedConnections.flatMap((fakeConnection) => fakeConnection.executedStatements.map((statement) => ({
            text: statement.text,
            parameters: statement.parameters,
        }))),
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

    describe("inside a transaction", () => {
        test("a refused bind never reaches the session, so the transaction is not aborted and still commits", async () => {
            const harness = buildHarness();

            const refusal = await harness.connection.transaction(async (transaction) =>
            {
                const refusedSearch = await captureRejection(() => transaction.from(users).select(users.id).where(users.search.matches("a\uD800b")).get());

                await transaction.insert(teams).values({ name: "kept" }).execute();

                return refusedSearch;
            });

            expect(refusal).toBeInstanceOf(SqlCompilationError);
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
