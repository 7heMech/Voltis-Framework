import { describe, expect, test } from "bun:test";

import { FakeDatabase } from "#voltis/modules/Testing/Internal/Database/FakeDatabase";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { SqlCompilationError } from "#voltis/modules/Database/Errors/SqlCompilationError";
import { ensureTestLoggerBootstrapped } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { teams, users } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import type { DatabaseConnection } from "#voltis/modules/Database/DatabaseConnection";

/**
 * Regression: a string holding a NUL character (U+0000) passed every
 * check and reached the server, which stores no NUL in text: a text
 * bind was refused as an invalid byte sequence (22021) and a JSON
 * document as an unsupported escape (22P05), mid-statement. The
 * request answered 500, and inside a transaction the refusal aborted
 * it, so every later statement failed too.
 *
 * Every way a value reaches a statement now refuses one while the
 * statement is compiled, as it refuses a lone surrogate: the builder's
 * operand funnel with `QueryBuildError`, the raw and tagged compilers
 * with `SqlCompilationError`, and the grammar's one bind site for the
 * expressions that bind without the funnel. Nothing is sent, so a
 * transaction around a refusal still commits. Bytes holding a zero
 * byte, and every other control character, are sent as they are.
 */

ensureTestLoggerBootstrapped();

const NUL_REFUSAL = "a string holding a NUL character, not a database value";
const DOCUMENT_REFUSAL = "a JSON document holding a string with a NUL character, not a database value";

type Harness = {
    readonly connection: DatabaseConnection;
    sentStatements(): readonly { readonly text: string; readonly parameters: readonly unknown[] }[];
};

function buildHarness(): Harness
{
    const database = FakeDatabase.create({
        fallbackApplicationName: "voltis-nul-character-tests",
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

describe("NUL characters are refused before any statement is sent", () => {
    describe("the builder's operand funnel — QueryBuildError, at the call", () => {
        test.each([
            ["a comparison", () => users.email.eq("a\u0000b")],
            ["an in() list", () => users.email.in(["ok", "\u0000"])],
            ["an insert", () => buildHarness().connection.insert(teams).values({ name: "a\u0000b" })],
            ["an update", () => buildHarness().connection.update(teams).set({ name: "trailing \u0000" }).where(teams.id.eq(1))],
        ])("%s", (_label, buildQuery) => {
            const refusal = FailureCapture.thrown(buildQuery, QueryBuildError);

            expect(refusal.message).toContain("NUL character");
            expect(refusal.message).toContain("PostgreSQL stores no NUL character");
        });
    });

    describe("raw SQL and tagged templates — SqlCompilationError, at compile", () => {
        test("a positional parameter is refused by its position", async () => {
            const harness = buildHarness();

            const refusal = await FailureCapture.rejection(() => harness.connection.select("select $1::text as note", ["a\u0000b"]), SqlCompilationError);

            expect(refusal.message).toContain(`Positional parameter $1 is ${NUL_REFUSAL}`);
            expect(harness.sentStatements()).toEqual([]);
        });

        test("a named parameter is refused by its name", async () => {
            const harness = buildHarness();

            const refusal = await FailureCapture.rejection(() => harness.connection.select("select :note::text as note", { note: "\u0000" }), SqlCompilationError);

            expect(refusal.parameterName).toBe("note");
            expect(harness.sentStatements()).toEqual([]);
        });

        test("a template interpolation is refused", async () => {
            const harness = buildHarness();

            const refusal = await FailureCapture.rejection(async () => await harness.connection.sql`select ${"a\u0000b"}::text as note`, SqlCompilationError);

            expect(refusal.message).toContain(`A template interpolation is ${NUL_REFUSAL}`);
            expect(harness.sentStatements()).toEqual([]);
        });
    });

    describe("binds the grammar emits without the funnel — SqlCompilationError, at compile", () => {
        test.each([
            ["full-text search text, bound after its configuration", () => users.search.matches("a\u0000b"), "$2 is a string holding a NUL character"],
            ["a JSON key", () => users.meta.hasKey("a\u0000"), "$1 is a string holding a NUL character"],
            ["a list of JSON keys", () => users.meta.hasAnyKey(["ok", "\u0000"]), "$1 is an array holding a string with a NUL character"],
        ])("%s is refused when the statement compiles, and nothing is sent", async (_label, buildCondition, positionedRefusal) => {
            const harness = buildHarness();
            const query = harness.connection.from(users).select(users.id).where(buildCondition());

            const refusal = await FailureCapture.rejection(() => query.get(), SqlCompilationError);

            expect(refusal.message).toContain(`Bound parameter ${positionedRefusal}, not a database value`);
            expect(harness.sentStatements()).toEqual([]);
        });
    });

    describe("a JSON document holding one, as a key or a string at any depth", () => {
        test.each([
            ["a jsonb column's value", () => buildHarness().connection.update(users).set({ meta: { age: 1, tags: ["ok", "\u0000"] } }).where(users.id.eq(1))],
            ["a jsonb column's key", () => buildHarness().connection.update(users).set({ meta: { ["a\u0000"]: 1 } as never }).where(users.id.eq(1))],
            ["a document compared against", () => users.meta.contains({ tags: ["\u0000"] })],
        ])("is refused at the call when the builder binds it as %s", (_label, buildQuery) => {
            expect(FailureCapture.thrown(buildQuery, QueryBuildError).message).toContain("a JSON document holding a string with a NUL character");
        });

        test("raw SQL binding one is refused, and nothing is sent", async () => {
            const harness = buildHarness();

            const refusal = await FailureCapture.rejection(() => harness.connection.select("select $1::jsonb as doc", [{ note: "\u0000" }]), SqlCompilationError);

            expect(refusal.message).toContain(`Positional parameter $1 is ${DOCUMENT_REFUSAL}`);
            expect(harness.sentStatements()).toEqual([]);
        });
    });

    describe("inside a transaction", () => {
        test("a refused bind never reaches the session, so the transaction is not aborted and still commits", async () => {
            const harness = buildHarness();

            const refusals = await harness.connection.transaction(async (transaction) =>
            {
                const refusedSearch = await FailureCapture.rejection(() => transaction.from(users).select(users.id).where(users.search.matches("a\u0000b")).get());
                const refusedDocument = await FailureCapture.rejection(() => transaction.select("select $1::jsonb as doc", [{ note: "\u0000" }]));

                await transaction.insert(teams).values({ name: "kept" }).execute();

                return [refusedSearch, refusedDocument];
            });

            expect(refusals.map((refused) => refused instanceof SqlCompilationError)).toEqual([true, true]);
            expect(harness.sentStatements().map((statement) => statement.text)).toEqual([
                "begin",
                "insert into \"teams\" (\"name\") values ($1)",
                "commit",
            ]);
        });
    });

    describe("what is still sent", () => {
        test("bytes holding a zero byte are sent as they are, for a bytea column", async () => {
            const harness = buildHarness();
            const bytes = new Uint8Array([0x61, 0x00, 0x62]);

            await harness.connection.select("select $1::bytea as data", [bytes]);

            expect(harness.sentStatements().map((statement) => statement.parameters[0])).toEqual([bytes]);
        });

        test("every other control character is sent as it is, so only the NUL is refused", async () => {
            const harness = buildHarness();
            const controlCharacters = "\u0001\u0009\u001F\u007F";

            await harness.connection.select("select $1::text as note", [controlCharacters]);

            expect(harness.sentStatements().map((statement) => statement.parameters[0])).toEqual([controlCharacters]);
        });
    });
});
