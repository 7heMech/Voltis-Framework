import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import type { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import { DatabaseSessionDriver } from "@voltis/modules/Session/Drivers/Database/DatabaseSessionDriver";
import { SessionTableInstaller } from "@voltis/modules/Session/Drivers/Database/SessionTableInstaller";
import { SessionUserIdType } from "@voltis/modules/Session/Enums/SessionUserIdType";
import { SessionTableMismatchError } from "@voltis/modules/Session/Errors/SessionTableMismatchError";
import { SessionTableMissingError } from "@voltis/modules/Session/Errors/SessionTableMissingError";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { wireLiveManager } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

// `session:install-table`'s installer against real Postgres: the table it
// creates, run again safely, and every table it must refuse rather than
// pass over, since a table that lacks a column or holds another type of
// user id would fail later, at a request, where the cause is hard to see.
//
// Runs only under the open gate (`bun run test:session:live`); under
// `test:all` every case skips and the hooks return before any socket.

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "session_table_install" });

let manager: DatabaseManager | null = null;

/** An installer over `tableName` holding user ids of `userIdType`. */
function installerFor(tableName: string, userIdType: SessionUserIdType): SessionTableInstaller
{
    if (manager === null)
    {
        throw new Error("The live manager was not opened.");
    }

    return new SessionTableInstaller(manager.connection(), tableName, userIdType);
}

/** The columns of `tableName` in the test file's schema, with their types, as the server reports them. */
async function columnsOf(tableName: string): Promise<readonly (readonly [unknown, unknown])[]>
{
    const result = await harness.adminExecute(
        "select attname::text as name, format_type(atttypid, atttypmod) as type from pg_attribute "
        + "where attrelid = to_regclass($1) and attnum > 0 and not attisdropped order by attnum",
        [`"${harness.schemaName}"."${tableName}"`]
    );

    return result.rows.map((row) => [row["name"], row["type"]] as const);
}

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    ensureTestLoggerBootstrapped();
    await harness.start();
    manager = wireLiveManager(harness, { applicationName: "voltis-live-session-install", withEncryption: false }).manager;
});

beforeEach(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.resetOwnSchemas();
});

afterAll(async () =>
{
    await manager?.shutdown();
    await harness.stop();
});

describe("installing the session table", () =>
{
    liveTest("it creates the table with every column, then reports it installed when run again, leaving it as it was", async () =>
    {
        const installer = installerFor("sessions", SessionUserIdType.Bigint);

        expect(await installer.install()).toEqual({ tableName: "sessions", schemaName: harness.schemaName, outcome: "created" });

        const columnsAfterCreating = await columnsOf("sessions");

        expect(await installer.install()).toEqual({ tableName: "sessions", schemaName: harness.schemaName, outcome: "already-installed" });
        expect(await columnsOf("sessions")).toEqual(columnsAfterCreating);
        expect(columnsAfterCreating.map(([name]) => name)).toEqual([
            "id", "token_hash", "user_id", "payload", "ip_address", "user_agent",
            "created_at", "last_activity_at", "expires_at", "lock_owner", "locked_until",
        ]);
    });

    liveTest("user_id is a bigint or a uuid, as the setting says, and the other setting refuses the table, naming both types", async () =>
    {
        await installerFor("sessions", SessionUserIdType.Bigint).install();
        await installerFor("uuid_sessions", SessionUserIdType.Uuid).install();

        expect((await columnsOf("sessions")).find(([name]) => name === "user_id")).toEqual(["user_id", "bigint"]);
        expect((await columnsOf("uuid_sessions")).find(([name]) => name === "user_id")).toEqual(["user_id", "uuid"]);

        const refusal = await FailureCapture.rejection(
            async () => await installerFor("sessions", SessionUserIdType.Uuid).install(),
            SessionTableMismatchError
        );

        expect([refusal.schemaName, refusal.tableName, refusal.missingColumns, refusal.userIdColumnType]).toEqual([harness.schemaName, "sessions", [], "bigint"]);
        expect(refusal.message).toContain("session.userIdType");
    });

    liveTest("a table of that name that lacks a column is refused, naming the missing columns, and is left as it was", async () =>
    {
        await harness.adminExecuteRaw(
            `create table "${harness.schemaName}"."sessions" (id uuid primary key, token_hash text not null, user_id bigint, payload jsonb not null)`
        );

        const refusal = await FailureCapture.rejection(
            async () => await installerFor("sessions", SessionUserIdType.Bigint).install(),
            SessionTableMismatchError
        );

        expect(refusal.missingColumns).toEqual(["ip_address", "user_agent", "created_at", "last_activity_at", "expires_at", "lock_owner", "locked_until"]);
        expect((await columnsOf("sessions")).map(([name]) => name)).toEqual(["id", "token_hash", "user_id", "payload"]);
    });

    liveTest("a driver over a table that was never installed fails with SessionTableMissingError, naming the install command", async () =>
    {
        const driver = new DatabaseSessionDriver(
            (manager as DatabaseManager).connection(),
            "sessions",
            SessionUserIdType.Bigint
        );
        const refusal = await FailureCapture.rejection(async () => await driver.find("a".repeat(128)), SessionTableMissingError);

        expect(refusal.tableName).toBe("sessions");
        expect(refusal.message).toContain("bun voltis session:install-table");
    });
});
