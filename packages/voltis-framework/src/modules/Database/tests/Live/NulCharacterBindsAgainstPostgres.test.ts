import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { QueryExecutionError } from "#voltis/modules/Database/Errors/QueryExecutionError";
import { SqlCompilationError } from "#voltis/modules/Database/Errors/SqlCompilationError";
import { bytea } from "#voltis/modules/Database/Schema/Helpers/bytea";
import { idPrimaryKey } from "#voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { jsonb } from "#voltis/modules/Database/Schema/Helpers/jsonb";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { LiveDatabaseHarness } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { withLiveManager } from "#voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { ensureTestLoggerBootstrapped } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * Regression: a string holding a NUL character (U+0000) reached the
 * server, which refused the statement: a text bind as an invalid byte
 * sequence (22021), a JSON document as an unsupported escape (22P05).
 * Inside a transaction that refusal aborted it, so every statement
 * after failed too.
 *
 * This file first pins the server's refusal itself, sent past the
 * framework's checks, since it is why the framework refuses a NUL.
 * Then it proves against the server that every way a value reaches a
 * statement refuses one before anything is sent: nothing reaches the
 * table, and a transaction around the refusals still commits. Bytes
 * holding a zero byte, which a bytea column stores, still round-trip.
 *
 * Runs only under the open gate (`bun run test:database:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

ensureTestLoggerBootstrapped();

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "nul_character" });

const APPLICATION_NAME = "voltis-live-nul-character";

const notes = table("voltis_live_nul_character_notes", {
    id: idPrimaryKey(),
    body: text(),
    meta: jsonb<Record<string, string>>(),
    data: bytea().nullable(),
});

async function storedBodies(): Promise<readonly string[]>
{
    const result = await harness.adminExecute("select body from voltis_live_nul_character_notes order by id");

    return result.rows.map((row) => String(row["body"]));
}

beforeAll(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    await harness.adminExecuteRaw(`
        create table voltis_live_nul_character_notes (
            id bigint generated always as identity primary key,
            body text not null,
            meta jsonb not null,
            data bytea
        );
    `);
});

beforeEach(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.adminExecuteRaw("truncate voltis_live_nul_character_notes restart identity");
});

afterAll(async () => {
    if (liveDatabaseTestsEnabled() === true)
    {
        await harness.adminExecuteRaw("drop table if exists voltis_live_nul_character_notes");
    }

    await harness.stop();
});

describe("NUL characters against Postgres", () => {
    liveTest("the server itself refuses a NUL in text (22021) and in a JSON document (22P05), which is why the framework refuses it first", async () => {
        const textRefusal = await FailureCapture.rejection(
            () => harness.adminExecute("select $1::text as note", ["a\u0000b"]),
            QueryExecutionError
        );
        const documentRefusal = await FailureCapture.rejection(
            () => harness.adminExecute("select $1::jsonb as doc", [JSON.stringify({ note: "a\u0000b" })]),
            QueryExecutionError
        );

        expect(textRefusal.sqlState).toBe("22021");
        expect(documentRefusal.sqlState).toBe("22P05");
    });

    liveTest("text holding a NUL never reaches the table — the builder, raw SQL and a template all refuse it", async () => {
        const refusals = await withLiveManager(harness, { applicationName: APPLICATION_NAME, withEncryption: false }, async (connection) =>
        {
            return {
                builderRefusal: FailureCapture.thrown(() => connection.insert(notes).values({ body: "a\u0000b", meta: {} })),
                rawRefusal: await FailureCapture.rejection(() => connection.statement(
                    "insert into voltis_live_nul_character_notes (body, meta) values ($1, '{}')",
                    ["a\u0000b"]
                )),
                templateRefusal: await FailureCapture.rejection(async () =>
                    await connection.sql`insert into voltis_live_nul_character_notes (body, meta) values (${"trailing \u0000"}, '{}')`.affected()
                ),
            };
        });

        expect(refusals.builderRefusal).toBeInstanceOf(QueryBuildError);
        expect(refusals.rawRefusal).toBeInstanceOf(SqlCompilationError);
        expect(refusals.templateRefusal).toBeInstanceOf(SqlCompilationError);
        expect(await storedBodies()).toEqual([]);
    });

    liveTest("inside a transaction, refusals in text and in a JSON document never reach the session: the transaction commits", async () => {
        const refusals = await withLiveManager(harness, { applicationName: APPLICATION_NAME, withEncryption: false }, async (connection) =>
            await connection.transaction(async (transaction) =>
            {
                await transaction.insert(notes).values({ body: "before", meta: {} }).execute();

                const refusedText = await FailureCapture.rejection(
                    () => transaction.from(notes).select(notes.id).where(notes.body.eq("a\u0000b")).get()
                );
                const refusedDocument = FailureCapture.thrown(
                    () => transaction.insert(notes).values({ body: "document", meta: { note: "a\u0000b" } })
                );

                await transaction.insert(notes).values({ body: "after", meta: {} }).execute();

                return [refusedText, refusedDocument];
            })
        );

        expect(refusals.map((refused) => refused instanceof QueryBuildError)).toEqual([true, true]);
        expect(await storedBodies()).toEqual(["before", "after"]);
    });

    liveTest("bytes holding a zero byte round-trip through a bytea column exactly", async () => {
        const bytes = new Uint8Array([0x61, 0x00, 0x62, 0x00]);

        const stored = await withLiveManager(harness, { applicationName: APPLICATION_NAME, withEncryption: false }, async (connection) =>
        {
            await connection.insert(notes).values({ body: "bytes", meta: {}, data: bytes }).execute();

            return await connection.from(notes).select(notes.data).where(notes.body.eq("bytes")).first();
        });

        expect([...(stored?.data ?? [])]).toEqual([...bytes]);
    });
});
