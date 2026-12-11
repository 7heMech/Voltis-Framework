import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { LiveDatabaseHarness } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { SqlCompilationError } from "#voltis/modules/Database/Errors/SqlCompilationError";
import { withLiveManager } from "#voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { ensureTestLoggerBootstrapped } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { idPrimaryKey } from "#voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { jsonb } from "#voltis/modules/Database/Schema/Helpers/jsonb";
import { liveDatabaseTestsEnabled } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";

/**
 * Regression: a string holding a lone surrogate — half of a UTF-16
 * pair, with no UTF-8 form — was bound and sent a byte short. A row
 * inserted with "a", a lone surrogate and "b" was stored as "a" and
 * U+FFFD, the "b" silently lost; a trailing one arrived as bytes the
 * server refused (22021), aborting the caller's transaction.
 *
 * Every way a value reaches a statement now refuses one while the
 * statement is compiled, a JSON document holding one among them, which
 * would otherwise reach a jsonb column as an unpaired escape the server
 * refuses (22P02). These cases prove it against a real server: nothing
 * reaches the table, a transaction survives the refusal and commits,
 * and well-formed text — emoji of every shape included — still
 * round-trips exactly.
 *
 * Runs only under the open gate (`bun run test:database:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

ensureTestLoggerBootstrapped();

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "lone_surrogate" });

const APPLICATION_NAME = "voltis-live-lone-surrogate";

const notes = table("voltis_live_lone_surrogate_notes", {
    id: idPrimaryKey(),
    body: text(),
    meta: jsonb<Record<string, string>>(),
});

async function storedBodies(): Promise<readonly string[]>
{
    const result = await harness.adminExecute("select body from voltis_live_lone_surrogate_notes order by id");

    return result.rows.map((row) => String(row["body"]));
}

beforeAll(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    await harness.adminExecuteRaw(`
        create table voltis_live_lone_surrogate_notes (
            id bigint generated always as identity primary key,
            body text not null,
            meta jsonb not null
        );
    `);
});

beforeEach(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.adminExecuteRaw("truncate voltis_live_lone_surrogate_notes restart identity");
});

afterAll(async () => {
    if (liveDatabaseTestsEnabled() === true)
    {
        await harness.adminExecuteRaw("drop table if exists voltis_live_lone_surrogate_notes");
    }

    await harness.stop();
});

describe("lone surrogates against Postgres", () => {
    liveTest("text holding a lone surrogate never reaches the table — the builder, raw SQL and a template all refuse it", async () => {
        const refusals = await withLiveManager(harness, { applicationName: APPLICATION_NAME, withEncryption: false }, async (connection) => {
            let builderRefusal: unknown = null;

            try
            {
                connection.insert(notes).values({ body: "a\uD800b", meta: {} });
            }
            catch (thrown)
            {
                builderRefusal = thrown;
            }

            return {
                builderRefusal,
                rawRefusal: await FailureCapture.rejection(() => connection.statement(
                    "insert into voltis_live_lone_surrogate_notes (body, meta) values ($1, '{}')",
                    ["a\uD800b"]
                )),
                templateRefusal: await FailureCapture.rejection(async () =>
                    await connection.sql`insert into voltis_live_lone_surrogate_notes (body, meta) values (${"trailing \uD800"}, '{}')`.affected()
                ),
            };
        });

        expect(refusals.builderRefusal).toBeInstanceOf(QueryBuildError);
        expect(refusals.rawRefusal).toBeInstanceOf(SqlCompilationError);
        expect(refusals.templateRefusal).toBeInstanceOf(SqlCompilationError);
        expect(await storedBodies()).toEqual([]);
    });

    liveTest("inside a transaction a refused bind never reaches the session: the transaction stays healthy and commits", async () => {
        const refusal = await withLiveManager(harness, { applicationName: APPLICATION_NAME, withEncryption: false }, async (connection) =>
            await connection.transaction(async (transaction) =>
            {
                await transaction.insert(notes).values({ body: "before", meta: {} }).execute();

                // A JSON key binds without the operand funnel; the grammar
                // refuses it while the statement compiles.
                const refusedLookup = await FailureCapture.rejection(
                    () => transaction.from(notes).select(notes.id).where(notes.meta.hasKey("key \uDC00")).get()
                );

                await transaction.insert(notes).values({ body: "after", meta: {} }).execute();

                return refusedLookup;
            })
        );

        expect(refusal).toBeInstanceOf(SqlCompilationError);
        expect(await storedBodies()).toEqual(["before", "after"]);
    });

    liveTest("a JSON document holding one, as a value or a key, never reaches the server: a transaction around the refusals commits", async () => {
        const refusals = await withLiveManager(harness, { applicationName: APPLICATION_NAME, withEncryption: false }, async (connection) =>
            await connection.transaction(async (transaction) =>
            {
                await transaction.insert(notes).values({ body: "before", meta: {} }).execute();

                const builderRefusal = FailureCapture.thrown(
                    () => transaction.insert(notes).values({ body: "document", meta: { note: "a\uD800b" } }),
                    QueryBuildError
                );
                const rawRefusal = await FailureCapture.rejection(
                    () => transaction.statement("insert into voltis_live_lone_surrogate_notes (body, meta) values ($1, $2::jsonb)", ["raw", { ["\uDC00"]: "key" }]),
                    SqlCompilationError
                );

                await transaction.insert(notes).values({ body: "after", meta: { kept: "\u{1F642}" } }).execute();

                return [builderRefusal.message, rawRefusal.message];
            })
        );

        expect(refusals.every((message) => message.includes("a JSON document holding a string with a lone surrogate"))).toBe(true);
        expect(await storedBodies()).toEqual(["before", "after"]);
        expect((await harness.adminExecute("select meta from voltis_live_lone_surrogate_notes where body = 'after'")).rows).toEqual([{ meta: { kept: "\u{1F642}" } }]);
    });

    liveTest("well-formed text round-trips exactly — whole pairs, joined sequences, skin tones and combining marks", async () => {
        const wellFormedBodies = [
            "smile \u{1F642}",
            "family \u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}",
            "thumbs \u{1F44D}\u{1F3FD}",
            "cafe\u{301}",
        ];

        const echoed = await withLiveManager(harness, { applicationName: APPLICATION_NAME, withEncryption: false }, async (connection) =>
        {
            for (const body of wellFormedBodies)
            {
                await connection.insert(notes).values({ body, meta: { body } }).execute();
            }

            return await connection.scalar<string>("select $1::text", [wellFormedBodies[1]!]);
        });

        expect(await storedBodies()).toEqual(wellFormedBodies);
        expect(echoed).toBe(wellFormedBodies[1]);
    });
});
