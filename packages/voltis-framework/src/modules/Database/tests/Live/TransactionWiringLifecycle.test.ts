import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import { Application } from "@voltis/modules/System/Application";
import { DB } from "@voltis/modules/Database/DB";
import { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import { FixtureComposer } from "@voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { db } from "@voltis/modules/Database/Helpers/db";
import { getGlobalLogger } from "@voltis/modules/Logging/GlobalLoggerAccessor";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { resetFrameworkGlobals } from "@voltis/modules/Testing/Internal/System/FrameworkGlobalsReset";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { DatabaseConfigShape } from "@voltis/modules/Database/Config/DatabaseConfig";

/**
 * Transactions over the whole boot-wired stack: a genuine
 * `Application.boot()` over the composed `live-app` fixture, then the
 * ambient claim proven by `pg_backend_pid()` across every query
 * surface, `callCommand` joining the caller's span, sticky flagged at
 * BEGIN on a split entry, and the leak net — store-disposal and
 * stream-settlement alike — over a real boot. This is the assembly no
 * fake-driver tier and no directly-constructed manager can reach.
 *
 * Runs only under the open gate (`bun run test:database:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness();

const composer = new FixtureComposer({
    fixturesRootPath: fileURLToPath(new URL("../fixtures", import.meta.url)),
    temporaryDirectoryPrefix: "voltis-database-live-app-",
});

// Every application a test booted, so the afterEach can guarantee a
// settled shutdown (pools drained, signal state clean) even when a
// test fails midway.
const applicationsAwaitingTeardown = new Set<Application>();

const BACKEND_PID_SQL = "select pg_backend_pid()";
const APPLICATION_NAME_SQL = "select current_setting('application_name') as executed_on";

function databaseConfigSource(databaseConfig: DatabaseConfigShape): string
{
    return "// Composed over `live-app` as `config/database.ts` (generated from the live harness coordinates).\n"
        + "import type { DatabaseConfigShape } from \"@voltis/modules/Database/Config/DatabaseConfig\";\n\n"
        + `export const databaseConfig: DatabaseConfigShape = ${JSON.stringify(databaseConfig, null, 4)};\n`;
}

function singleEntryConfig(applicationName: string): DatabaseConfigShape
{
    return {
        default: "primary",
        bootCheck: "off",
        connections: {
            primary: harness.connectionConfigEntry({ applicationName }),
        },
    };
}

function dualEntryConfig(primaryApplicationName: string, secondaryApplicationName: string): DatabaseConfigShape
{
    return {
        default: "primary",
        bootCheck: "off",
        connections: {
            primary: harness.connectionConfigEntry({ applicationName: primaryApplicationName }),
            secondary: harness.connectionConfigEntry({ applicationName: secondaryApplicationName }),
        },
    };
}

function splitEntryConfig(readApplicationName: string, writeApplicationName: string): DatabaseConfigShape
{
    return {
        default: "primary",
        bootCheck: "off",
        connections: {
            primary: {
                ...harness.connectionConfigEntry(),
                read: { applicationName: readApplicationName },
                write: { applicationName: writeApplicationName },
            },
        },
    };
}

async function bootComposedApplication(databaseConfig: DatabaseConfigShape): Promise<Application>
{
    const composedRoot = await composer.compose("live-app", {
        "config/database.ts": { inlineSource: databaseConfigSource(databaseConfig) },
    });

    const application = new Application({ basePath: composedRoot });
    applicationsAwaitingTeardown.add(application);

    // Phase 1 of the logger bootstrap is console-only; silence it so
    // each boot's pre-config narrative stays out of the runner output.
    getGlobalLogger().setLevel(LogLevel.SILENT);

    await application.boot();

    return application;
}

/** Swap the booted logger onto a capturing transport for warn assertions. */
function captureBootedLogger(): CapturingTransport
{
    const capturingTransport = new CapturingTransport();
    getGlobalLogger().setTransports([capturingTransport]);
    getGlobalLogger().setLevel(LogLevel.DEBUG);

    return capturingTransport;
}

async function waitUntil(hasHappened: () => boolean | Promise<boolean>, description: string): Promise<void>
{
    const deadline = performance.now() + 3_000;

    while (performance.now() < deadline)
    {
        if (await hasHappened())
        {
            return;
        }

        await Bun.sleep(10);
    }

    throw new Error(`Timed out waiting until ${description}.`);
}

beforeAll(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
});

afterAll(async () => {
    await harness.stop();
});

describe("boot-wired transactions against voltis_test", () => {
    beforeEach(() => {
        resetFrameworkGlobals();
    });

    // Hook registration order is teardown order: settle every booted
    // application FIRST (its pools hold sockets and its recorder holds
    // files inside the composed root), remove composed roots second,
    // and sweep the process globals last.
    afterEach(async () => {
        const pendingTeardowns = [...applicationsAwaitingTeardown].map(
            (application) => application.shutdown()
        );

        applicationsAwaitingTeardown.clear();

        // Deliberately not swallowed: a teardown that rejects means a
        // test left an application in a state it did not account for.
        await Promise.all(pendingTeardowns);
    });

    afterEach(async () => {
        await FixtureComposer.removeAll();
    });

    afterEach(() => {
        resetFrameworkGlobals();
    });

    describe("the ambient claim across the boot-wired surfaces", () => {
        liveTest("db(), DB, the tagged form and a container-injected connection all ride the transaction's OWN backend", async () => {
            const application = await bootComposedApplication(singleEntryConfig("voltis-live-trxwiring-ambient"));
            const injectedConnection = await application.container.resolve(DatabaseConnection);

            await db().transaction(async (transaction) =>
            {
                const transactionPid = await transaction.scalar<number>(BACKEND_PID_SQL);

                // Every surface a handler might reach for lands on the
                // same server session — the server itself is the
                // witness that the ambient claim spans them all.
                expect(await db().scalar<number>(BACKEND_PID_SQL)).toBe(transactionPid);
                expect(await DB.scalar<number>(BACKEND_PID_SQL)).toBe(transactionPid);
                expect(await db().sql`select pg_backend_pid()`.value()).toBe(transactionPid);
                expect(await injectedConnection.scalar<number>(BACKEND_PID_SQL)).toBe(transactionPid);
            });
        });

        liveTest("a DIFFERENT connection name stays outside the span — its queries ride its own pool and backend", async () => {
            await bootComposedApplication(
                dualEntryConfig("voltis-live-trxwiring-primary", "voltis-live-trxwiring-secondary")
            );

            await db().transaction(async (transaction) =>
            {
                const transactionPid = await transaction.scalar<number>(BACKEND_PID_SQL);

                // The ambient claim is per connection NAME: the
                // secondary entry's queries are ordinary pool traffic.
                expect(await db("secondary").scalar<string>(APPLICATION_NAME_SQL)).toBe("voltis-live-trxwiring-secondary");
                expect(await db("secondary").scalar<number>(BACKEND_PID_SQL)).not.toBe(transactionPid);
            });
        });

        liveTest("callCommand inside a transaction joins it — the command's write lands on the caller's backend as a savepoint, durable only at the OUTER commit", async () => {
            const application = await bootComposedApplication(singleEntryConfig("voltis-live-trxwiring-command"));
            await DB.statement("create table voltis_live_trx_probe (source text not null, backend_pid int not null)");

            let commandExitCode = -1;

            await db().transaction(async (transaction) =>
            {
                const transactionPid = await transaction.scalar<number>(BACKEND_PID_SQL);

                const commandResult = await application.callCommand("db:trx-probe");
                commandExitCode = commandResult.exitCode;

                // Inside the span the command's row is visible on the
                // SAME session — and it recorded the caller's pid, so
                // its db().transaction() composed rather than opening
                // its own span.
                const commandRow = await transaction.selectOne<{ backend_pid: number }>(
                    "select backend_pid from voltis_live_trx_probe where source = 'command'"
                );
                expect(commandRow?.backend_pid).toBe(transactionPid);

                // Cross-session the row does not exist yet: the
                // command's "commit" was a savepoint release, and only
                // the outer commit makes it durable.
                const adminView = await harness.adminExecute("select count(*) as row_count from voltis_live_trx_probe");
                expect(Number(adminView.rows[0]?.["row_count"])).toBe(0);
            });

            expect(commandExitCode).toBe(0);

            const committedView = await harness.adminExecute("select source from voltis_live_trx_probe");
            expect(committedView.rows).toEqual([{ source: "command" }]);
        });
    });

    describe("routing state after a transaction", () => {
        liveTest("BEGIN flags sticky on the split entry — the frame's later reads stay on the write side, and a new frame resets", async () => {
            await bootComposedApplication(
                splitEntryConfig("voltis-live-trxwiring-read", "voltis-live-trxwiring-write")
            );

            await runInTestRequestScope(async () =>
            {
                expect(await db().scalar<string>(APPLICATION_NAME_SQL)).toBe("voltis-live-trxwiring-read");

                // A read-mode transaction is still write-natured at
                // BEGIN — the span itself rides the write pool.
                await db().transaction(async (transaction) =>
                {
                    expect(await transaction.scalar<string>(APPLICATION_NAME_SQL)).toBe("voltis-live-trxwiring-write");
                });

                // The BEGIN flagged sticky: this frame's plain reads
                // now ride the write side, so they can never miss the
                // transaction's own committed writes behind replication
                // lag.
                expect(await db().scalar<string>(APPLICATION_NAME_SQL)).toBe("voltis-live-trxwiring-write");
            });

            // A new frame carries no memory of the transaction.
            await runInTestRequestScope(async () =>
            {
                expect(await db().scalar<string>(APPLICATION_NAME_SQL)).toBe("voltis-live-trxwiring-read");
            });
        });
    });

    describe("the leak net over a real boot", () => {
        liveTest("a manual handle leaked in a request frame is rolled back at store disposal — warned, undone, and the connection back in the pool", async () => {
            await bootComposedApplication(singleEntryConfig("voltis-live-trxwiring-leak"));
            await DB.statement("create table voltis_live_leak_net (note text not null)");

            const capturedLogs = captureBootedLogger();
            const store = new RequestScopedInstanceStore();

            await runInTestRequestScope(async () =>
            {
                const leakedTransaction = await db().beginTransaction();
                await leakedTransaction.insert("insert into voltis_live_leak_net (note) values ('leaked')");
                // Deliberately NOT settled — the handler "returns" here.
            }, { store });

            store.dispose({ outcome: "completed" });

            await waitUntil(() => db().stats().write.inUse === 0, "the leaked handle's connection is back in the pool");
            await getGlobalLogger().flush();

            // The rollback was real: nothing became durable.
            const adminView = await harness.adminExecute("select count(*) as row_count from voltis_live_leak_net");
            expect(Number(adminView.rows[0]?.["row_count"])).toBe(0);

            const leakWarnings = capturedLogs.records().filter(
                (record) => record.message.includes("still open when its request settled")
            );
            expect(leakWarnings).toHaveLength(1);
            expect(leakWarnings[0]?.context["connection"]).toBe("primary");
        });

        liveTest("a handle leaked by a STREAMED route survives the handler's return and is swept at stream settlement", async () => {
            const application = await bootComposedApplication(singleEntryConfig("voltis-live-trxwiring-stream"));
            await DB.statement("create table voltis_live_streamed_leak (note text not null)");

            const capturedLogs = captureBootedLogger();
            application.run();

            const response = await fetch(`${application.serverUrl}/database/streamed-leak`);
            expect(response.status).toBe(200);

            if (response.body === null)
            {
                throw new Error("The streamed-leak route returned no body stream.");
            }

            const bodyReader = response.body.getReader();
            const streamDecoder = new TextDecoder();
            const firstChunk = await bodyReader.read();
            expect(streamDecoder.decode(firstChunk.value)).toContain("first-chunk");

            // Mid-stream, the handler has long returned — yet the
            // leaked handle still holds its connection, because a
            // streamed response's request settles at STREAM settlement,
            // not at handler return.
            expect(db().stats().write.inUse).toBe(1);

            let remainingBody = "";
            let chunkResult = await bodyReader.read();
            while (chunkResult.done === false)
            {
                remainingBody += streamDecoder.decode(chunkResult.value, { stream: true });
                chunkResult = await bodyReader.read();
            }
            expect(remainingBody).toContain("second-chunk");

            // The stream has settled: the net fires — rollback, release,
            // and the warning.
            await waitUntil(() => db().stats().write.inUse === 0, "the stream-leaked handle's connection is released");
            await getGlobalLogger().flush();

            const adminView = await harness.adminExecute("select count(*) as row_count from voltis_live_streamed_leak");
            expect(Number(adminView.rows[0]?.["row_count"])).toBe(0);

            const leakWarnings = capturedLogs.records().filter(
                (record) => record.message.includes("still open when its request settled")
            );
            expect(leakWarnings).toHaveLength(1);
        }, 10_000);
    });
});
