import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { LiveDatabaseHarness } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { backendCount, waitForValue, withLiveManager } from "#voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { LiveUnitOfWork } from "#voltis/modules/Testing/Internal/Database/LiveUnitOfWork";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { ensureTestLoggerBootstrapped, flushTestLogger, installCapturingLogger } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import {
    keepLiveDatabaseState,
    liveDatabaseTestsEnabled,
} from "#voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { TableRepository } from "#voltis/modules/Database/Orm/Repositories/TableRepository";
import { idPrimaryKey } from "#voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import type { DriverConnection } from "#voltis/modules/Database/Drivers/DriverConnection";

/**
 * The live tier's foundation file: proves the harness mechanics every
 * other live test file leans on — connectivity through the module's own
 * driver, the runtime database-ownership guard, the schema each test
 * file keeps to (its tables and its extra schemas cleared, catalogue-
 * verified, and nothing of another test file's touched), the readers of
 * that schema's tables and columns, the search path every connection
 * it hands out carries, the bounded drop that names a
 * leaked lock's holder, the unit-of-work binding the ORM's live files
 * commit through, and the keep-flag/self-heal pair: kept state
 * survives `stop()`, and the next `start()` clears it without failing.
 *
 * Runs only under the open gate (`bun run test:database:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

// The manager `withLiveManager` builds logs its shutdown.
ensureTestLoggerBootstrapped();

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "harness" });

const TABLE_IN_SCHEMA_SQL =
    "select exists(select 1 from information_schema.tables "
    + "where table_schema = $1 and table_name = $2) as does_exist";
const SCHEMA_EXISTS_SQL =
    "select exists(select 1 from information_schema.schemata "
    + "where schema_name = $1) as does_exist";
const EFFECTIVE_SEARCH_PATH_SQL = "select array_to_string(current_schemas(false), ',') as search_path";

/** The table the unit-of-work binding's cases write through a repository. */
const bindingNotes = table("voltis_live_binding_notes", { id: idPrimaryKey(), body: text() });

class BindingNoteRepository extends TableRepository<typeof bindingNotes>
{
    protected readonly table = bindingNotes;
}

async function tableExistsIn(schemaName: string, tableName: string): Promise<boolean>
{
    const result = await harness.adminExecute(TABLE_IN_SCHEMA_SQL, [schemaName, tableName]);

    return result.rows[0]?.["does_exist"] === true;
}

async function schemaExists(schemaName: string): Promise<boolean>
{
    const result = await harness.adminExecute(SCHEMA_EXISTS_SQL, [schemaName]);

    return result.rows[0]?.["does_exist"] === true;
}

async function tableExistsVia(connection: DriverConnection, schemaName: string, tableName: string): Promise<boolean>
{
    const result = await connection.execute({ text: TABLE_IN_SCHEMA_SQL, parameters: [schemaName, tableName] });

    return result.rows[0]?.["does_exist"] === true;
}

async function effectiveSearchPathOf(connection: DriverConnection): Promise<string>
{
    const result = await connection.execute({ text: EFFECTIVE_SEARCH_PATH_SQL, parameters: [] });

    return String(result.rows[0]?.["search_path"]);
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

describe("LiveDatabaseHarness against voltis_test", () => {
    liveTest("connects through the module's own driver and the server agrees this is the suite-owned database", async () => {
        const identity = await harness.adminExecute(
            "select current_database() as database_name, version() as server_version"
        );

        expect(identity.rows[0]?.["database_name"]).toBe(LiveDatabaseHarness.DATABASE_NAME);
        expect(String(identity.rows[0]?.["server_version"])).toContain("PostgreSQL");
    });

    liveTest("public holds no suite objects: every test file writes into its own schema, so one here escaped its test file's schema and would outlive every run", async () => {
        // Nothing drops `public` any more, so a write that reached it —
        // a connection that lost the test file's search path — would stay,
        // and a later unqualified read could find it there.
        const escaped = await harness.adminExecute(
            "select relation.relname from pg_class relation join pg_namespace schema on schema.oid = relation.relnamespace "
            + "where schema.nspname = 'public' and relation.relname like 'voltis\\_live\\_%' escape '\\' order by relation.relname"
        );

        expect(escaped.rows.map((row) => row["relname"])).toEqual([]);
    });

    liveTest("resetOwnSchemas() clears the test file's tables and its extra schemas, and leaves its own schema empty and usable", async () => {
        const scratchSchema = harness.extraSchemaName("scratch");

        await harness.adminExecuteRaw(
            "create table voltis_live_reset_probe (id serial primary key); "
            + `create schema ${scratchSchema}; `
            + `create table ${scratchSchema}.inner_probe (id serial primary key);`
        );
        expect(await tableExistsIn(harness.schemaName, "voltis_live_reset_probe")).toBe(true);
        expect(await schemaExists(scratchSchema)).toBe(true);

        await harness.resetOwnSchemas();

        expect(await tableExistsIn(harness.schemaName, "voltis_live_reset_probe")).toBe(false);
        expect(await schemaExists(scratchSchema)).toBe(false);
        expect(await schemaExists(harness.schemaName)).toBe(true);

        await harness.adminExecuteRaw("create table voltis_live_after_reset (label text not null)");
        await harness.adminExecute(
            "insert into voltis_live_after_reset (label) values ($1)",
            ["the recreated schema accepts DDL and DML from the same role"]
        );

        const readBack = await harness.adminExecute("select label from voltis_live_after_reset");

        expect(readBack.rows[0]?.["label"]).toBe("the recreated schema accepts DDL and DML from the same role");
    });

    liveTest("tablesInOwnSchema() and columnsOf() read the test file's own schema as the catalogue holds it: its tables and views by name, and each column as a create table would declare it", async () => {
        const scratchSchema = harness.extraSchemaName("catalogue");

        await harness.resetOwnSchemas();
        await harness.adminExecuteRaw(
            "create table voltis_live_catalogue_notes (id bigint generated always as identity, body text not null default 'empty', "
            + "position integer generated by default as identity, noted_at timestamp(3) with time zone); "
            + "create view voltis_live_catalogue_view as select body from voltis_live_catalogue_notes; "
            + `create schema ${scratchSchema}; `
            + `create table ${scratchSchema}.voltis_live_catalogue_elsewhere (id serial primary key);`
        );

        expect(await harness.tablesInOwnSchema()).toEqual(["voltis_live_catalogue_notes", "voltis_live_catalogue_view"]);
        expect(await harness.columnsOf("voltis_live_catalogue_notes")).toEqual([
            { name: "id", declaration: "id bigint not null generated always as identity" },
            { name: "body", declaration: "body text not null default 'empty'::text" },
            { name: "position", declaration: "position integer not null generated by default as identity" },
            { name: "noted_at", declaration: "noted_at timestamp(3) with time zone" },
        ]);
        // A table the test file's own schema does not hold has no columns there.
        expect(await harness.columnsOf("voltis_live_catalogue_elsewhere")).toEqual([]);
    });

    liveTest("two harnesses keep apart: each has its own schema, and neither's reset or stop reaches the other's, even when one tag begins the other", async () => {
        // This test file's tag, `harness`, begins the neighbour's: the reset
        // must tell `voltis_live_harness_neighbour` from this test file's own
        // extra schemas, `voltis_live_harness__…`.
        const neighbour = new LiveDatabaseHarness({ fileTag: "harness_neighbour" });

        await neighbour.start();

        try
        {
            await harness.adminExecuteRaw("create table voltis_live_shared_name (owner text); insert into voltis_live_shared_name values ('this file')");
            await neighbour.adminExecuteRaw("create table voltis_live_shared_name (owner text); insert into voltis_live_shared_name values ('the neighbour')");

            expect((await harness.adminExecute("select owner from voltis_live_shared_name")).rows).toEqual([{ owner: "this file" }]);
            expect((await neighbour.adminExecute("select owner from voltis_live_shared_name")).rows).toEqual([{ owner: "the neighbour" }]);

            await harness.resetOwnSchemas();

            expect(await tableExistsIn(harness.schemaName, "voltis_live_shared_name")).toBe(false);
            expect(await tableExistsIn(neighbour.schemaName, "voltis_live_shared_name")).toBe(true);

            await harness.adminExecuteRaw("create table voltis_live_shared_name (owner text); insert into voltis_live_shared_name values ('this file')");
            await neighbour.resetOwnSchemas();

            expect(await tableExistsIn(neighbour.schemaName, "voltis_live_shared_name")).toBe(false);
            expect(await tableExistsIn(harness.schemaName, "voltis_live_shared_name")).toBe(true);
        }
        finally
        {
            await neighbour.stop();
        }

        expect(await schemaExists(neighbour.schemaName)).toBe(false);
        expect((await harness.adminExecute("select owner from voltis_live_shared_name")).rows).toEqual([{ owner: "this file" }]);
    });

    liveTest("regression: a second run of the same test file is refused while the first runs, naming its session, and leaves the first run's schema alone", async () => {
        // Two runs of one test file once dropped each other's schema mid-run,
        // and a table installed while it was gone landed in public.
        const secondRun = new LiveDatabaseHarness({ fileTag: harness.fileTag });

        await harness.adminExecuteRaw("create table voltis_live_first_run_marker (id integer)");

        let refusal: Error | null = null;

        try
        {
            await secondRun.start();
        }
        catch (startError)
        {
            refusal = startError instanceof Error ? startError : null;
        }

        expect(refusal?.message).toStartWith(
            `LiveDatabaseHarness cannot start the live test file tagged '${harness.fileTag}': another run of the same test file is ` +
            `already running against '${LiveDatabaseHarness.DATABASE_NAME}' (held by session pid `
        );
        expect(refusal?.message).toContain(`application 'voltis-live-harness-${harness.fileTag}'`);
        expect(refusal?.message).toEndWith(
            `Two runs of one test file share its schema, '${harness.schemaName}', so each would drop and recreate the other's ` +
            "tables while it ran. Wait for the other run to finish, or stop it, then run this test file again."
        );
        expect(await tableExistsIn(harness.schemaName, "voltis_live_first_run_marker")).toBe(true);

        // The refused start left nothing open, so its stop() does nothing either.
        await secondRun.stop();

        expect(await tableExistsIn(harness.schemaName, "voltis_live_first_run_marker")).toBe(true);

        await harness.adminExecuteRaw("drop table voltis_live_first_run_marker");
    });

    liveTest("a run of a different test file is never refused, and a test file's run is free again once its harness has stopped", async () => {
        const neighbour = new LiveDatabaseHarness({ fileTag: "harness_run_neighbour" });
        const neighbourAgain = new LiveDatabaseHarness({ fileTag: neighbour.fileTag });

        await neighbour.start();
        await neighbour.stop();
        await neighbourAgain.start();

        try
        {
            expect(await schemaExists(neighbourAgain.schemaName)).toBe(true);
        }
        finally
        {
            await neighbourAgain.stop();
        }
    });

    liveTest("every connection the harness hands out carries the test file's schema first, then public", async () => {
        expect(String((await harness.adminExecute(EFFECTIVE_SEARCH_PATH_SQL)).rows[0]?.["search_path"]))
            .toBe(`${harness.schemaName},public`);
        expect(harness.connectionTarget().searchPath).toEqual([harness.schemaName, "public"]);
        expect(harness.connectionConfigEntry().searchPath).toEqual([harness.schemaName, "public"]);

        const opened = await harness.openConnection({ applicationName: "voltis-live-harness-search-path" });

        try
        {
            expect(await effectiveSearchPathOf(opened)).toBe(`${harness.schemaName},public`);

            // The functional proof: unqualified DDL lands in the test file's schema.
            await opened.executeRaw("create table voltis_live_search_path_probe (id int)");
            expect(await tableExistsIn(harness.schemaName, "voltis_live_search_path_probe")).toBe(true);
            expect(await tableExistsIn("public", "voltis_live_search_path_probe")).toBe(false);
        }
        finally
        {
            await opened.close();
        }

        const managedSearchPath = await withLiveManager(
            harness,
            { applicationName: "voltis-live-harness-managed-path", withEncryption: false },
            async (connection) => await connection.scalar<string>(EFFECTIVE_SEARCH_PATH_SQL)
        );

        expect(managedSearchPath).toBe(`${harness.schemaName},public`);
    });

    liveTest("a drop blocked past its lock timeout fails within it, naming the session that holds the lock", async () => {
        const blocked = new LiveDatabaseHarness({ fileTag: "harness_blocked" });

        await blocked.start();
        await blocked.adminExecuteRaw("create table voltis_live_locked_probe (id int)");

        const holder = await blocked.openConnection({ applicationName: "voltis-live-harness-lock-holder" });

        try
        {
            await holder.execute({ text: "begin", parameters: [] });
            await holder.execute({ text: "select count(*) from voltis_live_locked_probe", parameters: [] });

            const holderPid = await blocked.backendPidOf(holder);
            const stopStartedAt = performance.now();
            const failure = await FailureCapture.rejection(() => blocked.stop());
            const stopTookMs = performance.now() - stopStartedAt;

            expect(failure).toBeInstanceOf(Error);
            expect((failure as Error).message).toContain(`could not drop schema '${blocked.schemaName}' within its ${LiveDatabaseHarness.DROP_LOCK_TIMEOUT_MS}ms lock timeout`);
            expect((failure as Error).message).toContain(`pid ${holderPid} ('voltis-live-harness-lock-holder', idle in transaction)`);
            expect(stopTookMs).toBeGreaterThanOrEqual(LiveDatabaseHarness.DROP_LOCK_TIMEOUT_MS - 50);
            expect(stopTookMs).toBeLessThan(LiveDatabaseHarness.DROP_LOCK_TIMEOUT_MS + 2_000);
        }
        finally
        {
            await holder.close();
        }

        // The failed stop() still closed its admin connection; a fresh
        // start() clears the leftover schema, and the stop after it
        // drops it, with the holder gone.
        await blocked.start();
        await blocked.stop();

        expect(await schemaExists(blocked.schemaName)).toBe(false);
    }, 15_000);

    liveTest("the live unit of work commits through a repository into the test file's schema, under the case's application name, and leaves no backend once released", async () => {
        const applicationName = "voltis-live-harness-unit-of-work";

        await harness.adminExecuteRaw("create table voltis_live_binding_notes (id bigint generated always as identity primary key, body text not null)");

        const unitOfWork = LiveUnitOfWork.bind(harness, { applicationName: applicationName, withEncryption: false });
        const repository = new BindingNoteRepository();

        try
        {
            const noteId = await unitOfWork.inRequest(async () =>
            {
                const made = repository.make({ body: "committed live" });

                repository.stage(made);
                await unitOfWork.engine.commit();

                // A presence check after use: the backend that ran the
                // commit is the case's, idle in its pool until release.
                expect(await backendCount(harness, applicationName)).toBe(1);

                return repository.persisted(made).id;
            });

            expect((await harness.adminExecute(`select id, body from ${harness.schemaName}.voltis_live_binding_notes`)).rows).toEqual([
                { id: String(noteId), body: "committed live" },
            ]);
        }
        finally
        {
            await unitOfWork.release();
            await harness.adminExecuteRaw("drop table voltis_live_binding_notes");
        }

        await waitForValue(
            async () => await backendCount(harness, applicationName),
            (count) => count === 0,
            "the released manager's backends have left"
        );
    });

    liveTest("the live unit of work's engine reads the tree's orm block: past a tracking threshold of one, a request reading two rows warns once", async () => {
        await harness.adminExecuteRaw(
            "create table voltis_live_binding_notes (id bigint generated always as identity primary key, body text not null); "
            + "insert into voltis_live_binding_notes (body) values ('first'), ('second');"
        );

        const { transport, restore } = installCapturingLogger();
        const unitOfWork = LiveUnitOfWork.bind(harness, {
            applicationName: "voltis-live-harness-unit-of-work-orm",
            withEncryption: false,
            databaseConfig: { orm: { trackedObjectWarningThreshold: 1 } },
        });

        try
        {
            const read = await unitOfWork.inRequest(async () => await new BindingNoteRepository().all());

            await flushTestLogger();

            const trackingWarnings = transport.records().filter((record) => record.level === LogLevel.WARN && record.message.includes("more than its warning threshold of 1"));

            expect(read).toHaveLength(2);
            expect(trackingWarnings).toHaveLength(1);
        }
        finally
        {
            await unitOfWork.release();
            restore();
            await harness.adminExecuteRaw("drop table voltis_live_binding_notes");
        }
    });

    liveTest("keep-mode preserves the test file's schema across stop(), and the next start() clears it", async () => {
        const savedKeepValue = process.env["VOLTIS_TEST_DATABASE_KEEP"];

        try
        {
            await harness.adminExecuteRaw("create table voltis_live_keepme (id serial primary key)");

            process.env["VOLTIS_TEST_DATABASE_KEEP"] = "true";
            expect(keepLiveDatabaseState()).toBe(true);
            await harness.stop();

            // The harness is stopped, so survival is checked over a
            // fresh independent connection.
            const inspection = await harness.openConnection({ applicationName: "voltis-live-keep-check" });

            try
            {
                expect(await tableExistsVia(inspection, harness.schemaName, "voltis_live_keepme")).toBe(true);
            }
            finally
            {
                await inspection.close();
            }
        }
        finally
        {
            if (savedKeepValue === undefined)
            {
                delete process.env["VOLTIS_TEST_DATABASE_KEEP"];
            }
            else
            {
                process.env["VOLTIS_TEST_DATABASE_KEEP"] = savedKeepValue;
            }
        }

        // The self-heal: a fresh start() clears whatever the kept run
        // left behind — a later run can never fail on leftovers.
        await harness.start();
        expect(await tableExistsIn(harness.schemaName, "voltis_live_keepme")).toBe(false);

        // Left deliberately: under `test:database:live:keep` this is
        // the inspectable artefact the run leaves in voltis_test; a
        // normal run's afterAll cleanup removes it.
        await harness.adminExecuteRaw("create table voltis_live_leftover (id serial primary key)");
    });
});
