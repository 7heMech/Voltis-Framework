import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import { Application } from "@voltis/modules/System/Application";
import { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { DB } from "@voltis/modules/Database/DB";
import { FixtureComposer } from "@voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { db } from "@voltis/modules/Database/Helpers/db";
import { getGlobalLogger } from "@voltis/modules/Logging/GlobalLoggerAccessor";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { resetFrameworkGlobals } from "@voltis/modules/Testing/Internal/System/FrameworkGlobalsReset";
import { waitUntil } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";
import type { DatabaseConfigShape } from "@voltis/modules/Database/Config/DatabaseConfig";

/**
 * The query builder through a genuinely BOOTED application: a real
 * `Application.boot()` over the composed `live-app` fixture, a real
 * HTTP server, a real socket, and the live database underneath.
 *
 * Three things exist only at this assembly. A statement issued from a
 * named route carries that route's name to the server, which is what
 * makes a slow query in `pg_stat_activity` traceable to the endpoint
 * that issued it. A cursor minted by the app's own codec is read back
 * by it, and a tampered one is a 400 rather than a 500. And a
 * STREAMED response pulls its rows after the handler has returned —
 * so a client that disconnects mid-stream leaves an open cursor
 * behind, and only the request-settlement net gets that connection
 * back.
 *
 * Runs only under the open gate (`bun run test:database:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness();

const composer = new FixtureComposer({
    fixturesRootPath: fileURLToPath(new URL("../fixtures", import.meta.url)),
    temporaryDirectoryPrefix: "voltis-database-live-qb-app-",
});

const APPLICATION_NAME = "voltis-live-qb-app";

/** Every application a case booted, so teardown is guaranteed even when one fails midway. */
const applicationsAwaitingTeardown = new Set<Application>();

function databaseConfigSource(databaseConfig: DatabaseConfigShape): string
{
    return "// Composed over `live-app` as `config/database.ts` (generated from the live harness coordinates).\n"
        + "import type { DatabaseConfigShape } from \"@voltis/modules/Database/Config/DatabaseConfig\";\n\n"
        + `export const databaseConfig: DatabaseConfigShape = ${JSON.stringify(databaseConfig, null, 4)};\n`;
}

function annotatedConfig(): DatabaseConfigShape
{
    return {
        default: "primary",
        bootCheck: "off",
        annotations: { enabled: true },
        connections: { primary: harness.connectionConfigEntry({ applicationName: APPLICATION_NAME }) },
    };
}

/** The booted app beside the root it was composed into — the root is how a case reaches the fixture's own classes. */
type ComposedApplication = {
    readonly application: Application;
    readonly composedRoot: string;
};

async function bootComposedApplication(databaseConfig: DatabaseConfigShape): Promise<ComposedApplication>
{
    const composedRoot = await composer.compose("live-app", {
        "config/database.ts": { inlineSource: databaseConfigSource(databaseConfig) },
    });

    const application = new Application({ basePath: composedRoot });

    applicationsAwaitingTeardown.add(application);
    getGlobalLogger().setLevel(LogLevel.SILENT);
    await application.boot();

    return { application, composedRoot };
}

/** Swap the booted logger onto a capturing transport, for the warn assertions. */
function captureBootedLogger(): CapturingTransport
{
    const capturingTransport = new CapturingTransport();

    getGlobalLogger().setTransports([capturingTransport]);
    getGlobalLogger().setLevel(LogLevel.DEBUG);

    return capturingTransport;
}

/** The statement text the server currently holds for this app's backends. */
async function statementsSeenByServer(): Promise<readonly string[]> 
{
    const result = await harness.adminExecute(
        "select query from pg_stat_activity where application_name = $1",
        [APPLICATION_NAME]
    );

    return result.rows.map((row) => String(row["query"]));
}

beforeAll(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    await harness.adminExecuteRaw("set lock_timeout = '3s'");
});

afterEach(async () => {
    for (const application of applicationsAwaitingTeardown)
    {
        await application.shutdown().catch(() => undefined);
    }

    applicationsAwaitingTeardown.clear();
    await FixtureComposer.removeAll();
    resetFrameworkGlobals();
});

afterAll(async () => {
    if (liveDatabaseTestsEnabled() === true)
    {
        await harness.adminExecuteRaw("drop table if exists voltis_live_qb_app_notes");
    }

    await harness.stop();
});

/** The table the fixture declares; the rows are this file's own. */
async function seedNotes(): Promise<void>
{
    await DB.statement(
        "create table if not exists voltis_live_qb_app_notes (id serial primary key, body text not null, position integer not null)"
    );
    await DB.statement("truncate voltis_live_qb_app_notes restart identity");
    await DB.statement(
        "insert into voltis_live_qb_app_notes (body, position) values ('first', 1), ('second', 2), ('third', 3), ('fourth', 4)"
    );
}

describe("the query builder through a booted application", () => {
    describe("a named route's statement is traceable to its route", () => {
        liveTest("the annotation the server sees names the app, the framework build and the ROUTE", async () => {
            const { application } = await bootComposedApplication(annotatedConfig());

            await seedNotes();
            application.run();

            const response = await fetch(`${application.serverUrl}/database/builder-probe`);

            expect(response.status).toBe(200);
            expect(await response.json()).toEqual({ total: 4 });

            const seen = await statementsSeenByServer();
            const annotated = seen.filter((statement) => statement.includes("route='probe.builder'"));

            expect(annotated).not.toHaveLength(0);
            expect(annotated[0]).toContain("application=");
            expect(annotated[0]).toContain("framework='voltis%3A");
        }, 20_000);

        liveTest("a command dispatched in-process carries the COMMAND's name instead", async () => {
            const { application, composedRoot } = await bootComposedApplication(annotatedConfig());

            await seedNotes();

            // The command class is the fixture's own, so it is imported
            // from the composed root the app actually booted.
            const { BuilderProbeCommand } = await import(
                `${composedRoot}/modules/Probe/Interface/Commands/BuilderProbeCommand.ts`
            ) as { BuilderProbeCommand: never };
            const result = await application.callCommand(BuilderProbeCommand);

            expect(result.exitCode).toBe(0);

            const seen = await statementsSeenByServer();

            expect(seen.some((statement) => statement.includes("command='db%3Abuilder-probe'"))).toBe(true);
        }, 20_000);
    });

    describe("cursors minted and read by the app's own codec", () => {
        liveTest("a page's cursor walks the next page over HTTP", async () => {
            const { application } = await bootComposedApplication(annotatedConfig());

            await seedNotes();
            application.run();

            const firstPage = await (await fetch(`${application.serverUrl}/database/builder-page`)).json() as {
                items: string[];
                nextCursor: string;
                hasNext: boolean;
            };

            expect(firstPage.items).toEqual(["first", "second"]);
            expect(firstPage.hasNext).toBe(true);

            const secondPage = await (await fetch(
                `${application.serverUrl}/database/builder-page?after=${encodeURIComponent(firstPage.nextCursor)}`
            )).json() as { items: string[] };

            expect(secondPage.items).toEqual(["third", "fourth"]);
        }, 20_000);

        liveTest("a tampered cursor is a 400 carrying the error's own code — never a 500, and never a hint at which check failed", async () => {
            const { application } = await bootComposedApplication(annotatedConfig());

            await seedNotes();
            application.run();

            const firstPage = await (await fetch(`${application.serverUrl}/database/builder-page`)).json() as {
                nextCursor: string;
            };
            const tampered = `${firstPage.nextCursor.slice(0, -2)}${firstPage.nextCursor.slice(-2) === "AA" ? "BB" : "AA"}`;
            const response = await fetch(
                `${application.serverUrl}/database/builder-page?after=${encodeURIComponent(tampered)}`
            );

            expect(response.status).toBe(400);
            expect(await response.json()).toEqual({ code: "database-cursor-invalid" });
        }, 20_000);
    });

    describe("a client that disconnects mid-stream", () => {
        liveTest("the abandoned cursor is swept at request settlement: the leak is named, the connection comes back, and the pool serves again", async () => {
            // The whole point of the request-settlement net. The
            // handler returned long ago; the producer is pulling rows
            // inside the request's own scope, and the client vanishing
            // is the one thing nothing else can clean up.
            const { application } = await bootComposedApplication(annotatedConfig());

            await seedNotes();

            const capturedLogs = captureBootedLogger();

            application.run();

            const abortController = new AbortController();
            const response = await fetch(`${application.serverUrl}/database/builder-stream`, {
                signal: abortController.signal,
            });

            expect(response.status).toBe(200);

            if (response.body === null)
            {
                throw new Error("The builder-stream route returned no body stream.");
            }

            const bodyReader = response.body.getReader();
            const firstChunk = await bodyReader.read();

            expect(new TextDecoder().decode(firstChunk.value)).toContain("first");

            // Mid-stream: the cursor is open and holding a connection.
            expect(db().stats().write.inUse).toBe(1);

            abortController.abort();

            await waitUntil(
                () => db().stats().write.inUse === 0,
                "the abandoned stream's connection is back in the pool",
                5_000
            );
            await getGlobalLogger().flush();

            const leakWarnings = capturedLogs.records().filter(
                (record) => record.message.includes("still open when its request settled")
            );

            expect(leakWarnings).toHaveLength(1);
            expect(leakWarnings[0]?.context["connection"]).toBe("primary");

            // Nothing was evicted, and the next request is served from
            // the same pool.
            expect(db().stats().write.evictedTotal).toBe(0);

            const afterDisconnect = await fetch(`${application.serverUrl}/database/builder-probe`);

            expect(await afterDisconnect.json()).toEqual({ total: 4 });
        }, 20_000);

        liveTest("the streamed statement ran inside the REQUEST's scope — it carries the route's own annotation", async () => {
            const { application } = await bootComposedApplication(annotatedConfig());

            await seedNotes();
            application.run();

            const response = await fetch(`${application.serverUrl}/database/builder-stream`);

            if (response.body === null)
            {
                throw new Error("The builder-stream route returned no body stream.");
            }

            const bodyReader = response.body.getReader();

            await bodyReader.read();

            const seen = await statementsSeenByServer();

            expect(seen.some((statement) => statement.includes("route='probe.stream'"))).toBe(true);

            // Cancelling settles the request, which sweeps the stream —
            // waited on here so the case ends with its connection back
            // rather than leaving the teardown to force-close it.
            await bodyReader.cancel();
            await waitUntil(
                () => db().stats().write.inUse === 0,
                "the cancelled stream's connection is back in the pool",
                5_000
            );
        }, 20_000);
    });
});
