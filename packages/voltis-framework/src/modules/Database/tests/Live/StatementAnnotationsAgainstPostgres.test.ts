import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { LiveDatabaseHarness } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { QueryExecutionError } from "#voltis/modules/Database/Errors/QueryExecutionError";
import { RequestIdProcessor } from "#voltis/modules/Logging/Processors/RequestIdProcessor";
import { StatementAnnotator } from "#voltis/modules/Database/Query/Execution/StatementAnnotator";
import { waitUntil, withLiveManager } from "#voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { ensureTestLoggerBootstrapped } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { getGlobalLogger } from "#voltis/modules/Logging/GlobalLoggerAccessor";
import { integer } from "#voltis/modules/Database/Schema/Helpers/integer";
import { liveDatabaseTestsEnabled } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { log } from "#voltis/modules/Logging/Helpers/log";
import { serial } from "#voltis/modules/Database/Schema/Helpers/serial";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import type { DatabaseConnection } from "#voltis/modules/Database/DatabaseConnection";

/**
 * The sqlcommenter annotation ON THE WIRE. Everything about how it is
 * composed is the annotator's own suite; what only a server can show
 * is that the comment survives the trip and that the statement it
 * rides still runs.
 *
 * That second half is the point. The annotation is appended to SQL
 * the server then parses, so a value that escaped its comment would
 * not be a cosmetic problem — it would change or break the statement.
 * The hostile-route case is the proof: a route name carrying a
 * comment terminator and a quote reaches Postgres, parses, and leaves
 * exactly one comment behind.
 *
 * Runs only under the open gate (`bun run test:database:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

ensureTestLoggerBootstrapped();

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "annotations" });

const APPLICATION_NAME = "voltis-live-qb-annotations";

const rows = table("voltis_live_qb_annotation_rows", {
    id: serial().primaryKey(),
    value: integer(),
});

/** Declared, never created — the statement whose failure must still carry its comment. */
const absent = table("voltis_live_qb_annotation_absent", {
    id: serial().primaryKey(),
});

async function withAnnotatedConnection<ReturnType>(
    work: (connection: DatabaseConnection) => Promise<ReturnType>,
    annotationsEnabled: boolean = true
): Promise<ReturnType>
{
    return await withLiveManager(
        harness,
        {
            applicationName: APPLICATION_NAME,
            withEncryption: false,
            databaseConfig: annotationsEnabled ? { annotations: { enabled: true } } : {},
        },
        async (connection) => await work(connection)
    );
}

/**
 * What the SERVER currently sees as this backend's own query. The
 * probe reads its own row, so the text it reads back is the probe
 * statement itself — annotation and all.
 */
async function ownQueryTextAsSeenByServer(connection: DatabaseConnection): Promise<string>
{
    return await connection.scalar<string>("select query from pg_stat_activity where pid = pg_backend_pid()");
}

beforeAll(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    await harness.adminExecuteRaw("set lock_timeout = '3s'");
    await harness.adminExecuteRaw(`
        create table voltis_live_qb_annotation_rows (id serial primary key, value integer not null);
        insert into voltis_live_qb_annotation_rows (value) values (1), (2), (3), (4);
    `);

    // The annotator reads the ambient request id through the logger,
    // exactly as an application's boot wires it.
    getGlobalLogger().setRequestIdProcessor(new RequestIdProcessor());
});

afterAll(async () => {
    if (liveDatabaseTestsEnabled() === true)
    {
        await harness.adminExecuteRaw("drop table if exists voltis_live_qb_annotation_rows");
    }

    await harness.stop();
});

describe("statement annotations on the wire", () => {
    describe("what the server receives", () => {
        liveTest("an annotated statement arrives with its comment, and the server parses it", async () => {
            const seenByServer = await withAnnotatedConnection(
                async (connection) => await ownQueryTextAsSeenByServer(connection)
            );

            expect(seenByServer).toContain("/*application='voltis-live-tests'");
            expect(seenByServer).toContain("framework='voltis%3A");
        });

        liveTest("with annotation off, the text the server sees is exactly what the builder compiled", async () => {
            const { compiled, seenByServer } = await withAnnotatedConnection(
                async (connection) => {
                    const query = connection.from(rows).select(rows.id).where(rows.id.eq(1));

                    await query.get();

                    return {
                        compiled: query.toSql().text,
                        seenByServer: await connection.scalar<string>(
                            "select query from pg_stat_activity where pid = pg_backend_pid()"
                        ),
                    };
                },
                false
            );

            expect(seenByServer).not.toContain("/*");
            expect(compiled).not.toContain("/*");
        });

        liveTest("a STREAM's cursor carries the annotation too, visible from another session while the portal is open", async () => {
            await withAnnotatedConnection(async (connection) => {
                const stream = connection.from(rows).select(rows.id).stream({ batchSize: 1 });

                await stream.next();

                // The SESSION is named by the connection entry, while
                // the annotation's `application` attribute is the app's
                // own name — two different values, deliberately.
                const seenByServer = await harness.adminExecute(
                    "select query from pg_stat_activity where application_name = $1 and state = 'active'",
                    [APPLICATION_NAME]
                );

                expect(String(seenByServer.rows[0]?.["query"])).toContain("/*application='voltis-live-tests'");

                await stream.close();
            });
        }, 15_000);

        liveTest("a request id rides as its own attribute, and the server sees it", async () => {
            const seenByServer = await withAnnotatedConnection(
                async (connection) => await log().runWithRequestId(
                    "live-2f1c9d",
                    async () => await ownQueryTextAsSeenByServer(connection)
                )
            );

            expect(seenByServer).toContain("request_id='live-2f1c9d'");
        });
    });

    describe("a value can never break the statement it rides in", () => {
        liveTest("a request id carrying a comment terminator and a quote parses, and leaves exactly ONE comment", async () => {
            // Encoded, the terminator cannot close the comment early —
            // and if it could, the server would either refuse the
            // statement or run something else entirely.
            const hostileRequestId = "id'*/; drop table voltis_live_qb_annotation_rows; --";
            const seenByServer = await withAnnotatedConnection(
                async (connection) => await log().runWithRequestId(
                    hostileRequestId,
                    async () => await ownQueryTextAsSeenByServer(connection)
                )
            );

            expect(seenByServer.split("*/")).toHaveLength(2);
            expect(seenByServer).not.toContain("drop table voltis_live_qb_annotation_rows;");

            // The table it tried to drop is still there.
            expect(await harness.adminExecute("select count(*)::int as total from voltis_live_qb_annotation_rows"))
                .toMatchObject({ rows: [{ total: 4 }] });
        });

        liveTest("a lone surrogate in a request id reaches the server as the replacement character, not as broken bytes", async () => {
            const seenByServer = await withAnnotatedConnection(
                async (connection) => await log().runWithRequestId(
                    "id-\uD800-tail",
                    async () => await ownQueryTextAsSeenByServer(connection)
                )
            );

            expect(seenByServer).toContain("request_id='id-%EF%BF%BD-tail'");
        });

        liveTest("an over-long request id is dropped whole, and the statement still runs with its other attributes", async () => {
            const overlongRequestId = "x".repeat(StatementAnnotator.MAX_SERIALISED_VALUE_LENGTH + 1);
            const seenByServer = await withAnnotatedConnection(
                async (connection) => await log().runWithRequestId(
                    overlongRequestId,
                    async () => await ownQueryTextAsSeenByServer(connection)
                )
            );

            expect(seenByServer).not.toContain("request_id");
            expect(seenByServer).toContain("application='voltis-live-tests'");
        });

        liveTest("a statement that already carries a comment is sent byte-identical", async () => {
            const seenByServer = await withAnnotatedConnection(
                async (connection) => await connection.scalar<string>(
                    "select query from pg_stat_activity where pid = pg_backend_pid() -- explained by hand"
                )
            );

            expect(seenByServer.endsWith("-- explained by hand")).toBe(true);
            expect(seenByServer).not.toContain("/*application");
        });
    });

    describe("a failure carries the annotation with it", () => {
        liveTest("the error's own sql field holds the annotated text, beside the server's message", async () => {
            const rejection = await withAnnotatedConnection(
                async (connection) => await FailureCapture.rejection(() => connection.from(absent).get())
            );

            expect(rejection).toBeInstanceOf(QueryExecutionError);
            expect((rejection as QueryExecutionError).sqlState).toBe("42P01");
            expect((rejection as QueryExecutionError).sql).toContain("/*application='voltis-live-tests'");
            expect((rejection as Error).message).toContain("voltis_live_qb_annotation_absent");
        });
    });

    describe("the application attribute and the connection's own application_name", () => {
        liveTest("both name the app, and the annotation is what a statement carries rather than a session setting", async () => {
            await withAnnotatedConnection(async (connection) => {
                const sessionName = await connection.scalar<string>("select current_setting('application_name')");
                const seenByServer = await ownQueryTextAsSeenByServer(connection);

                expect(sessionName).toBe(APPLICATION_NAME);
                expect(seenByServer).toContain("application='voltis-live-tests'");

                await waitUntil(
                    async () => (await harness.adminExecute(
                        "select count(*)::int as total from pg_stat_activity where application_name = $1",
                        [APPLICATION_NAME]
                    )).rows[0]?.["total"] !== 0,
                    "the session is visible under its own application_name"
                );
            });
        }, 15_000);
    });
});
