import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { FrameworkEventDispatcher } from "@voltis/modules/Events/FrameworkEventDispatcher";
import { SessionTableInstaller } from "@voltis/modules/Session/Drivers/Database/SessionTableInstaller";
import { SessionUserIdType } from "@voltis/modules/Session/Enums/SessionUserIdType";
import { SessionInTransactionError } from "@voltis/modules/Session/Errors/SessionInTransactionError";
import { SessionDriverSource } from "@voltis/modules/Session/Internal/SessionDriverSource";
import { SessionToken } from "@voltis/modules/Session/Internal/SessionToken";
import { SessionManager } from "@voltis/modules/Session/SessionManager";
import { SessionSettings } from "@voltis/modules/Session/SessionSettings";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { wireLiveManager } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

// No session write runs inside a database transaction, on real Postgres
// and the module's own driver source. A write that joined a transaction
// would roll back with it after its event had gone out, and one on
// another connection would wait for ever on a row the transaction holds:
// Postgres sees no deadlock, since the transaction waits on the write and
// the write on the transaction's lock. The manager refuses both at once.
//
// Runs only under the open gate (`bun run test:session:live`); under
// `test:all` every case skips and the hooks return before any socket.

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "session_transactions" });

const NOW: Instant = Instant.fromIso("2026-11-16T12:00:00.000Z");

let databaseManager: DatabaseManager | null = null;

let sessions: SessionManager | null = null;

/** The manager's writes, with the operation each refusal names. */
const WRITES: readonly (readonly [string, (manager: SessionManager) => Promise<unknown>])[] = [
    ["revoke a user's session", async (manager) => await manager.revokeForUser(42, Bun.randomUUIDv7())],
    ["revoke a session", async (manager) => await manager.revoke(Bun.randomUUIDv7())],
    ["revoke a user's sessions", async (manager) => await manager.revokeAllForUser(42)],
    ["revoke every session", async (manager) => await manager.revokeEverySession()],
    ["prune expired sessions", async (manager) => await manager.pruneExpired()],
];

function opened(): { readonly databaseManager: DatabaseManager; readonly sessions: SessionManager }
{
    if (databaseManager === null || sessions === null)
    {
        throw new Error("The live database manager was not opened.");
    }

    return { databaseManager: databaseManager, sessions: sessions };
}

/** How many sessions the table holds, read through the admin connection. */
async function storedCount(): Promise<number>
{
    return Number((await harness.adminExecute(`select count(*)::int as row_count from "${harness.schemaName}"."sessions"`)).rows[0]?.["row_count"]);
}

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    ensureTestLoggerBootstrapped();
    await harness.start();

    const { manager, container } = wireLiveManager(harness, {
        applicationName: "voltis-live-session-transactions",
        withEncryption: false,
        databaseConfig: {
            connections: {
                primary: harness.connectionConfigEntry({ applicationName: "voltis-live-session-transactions" }),
                archive: harness.connectionConfigEntry({ applicationName: "voltis-live-session-transactions-archive" }),
            },
        },
    });
    const settings = SessionSettings.fromConfig({ enabled: true, driver: "database", userIdType: SessionUserIdType.Bigint, cookie: { name: "user_session" } });

    container.registerFrameworkSingleton(DatabaseManager as unknown as ServiceConstructor<DatabaseManager>, manager, "DatabaseManager");
    await new SessionTableInstaller(manager.connection(), "sessions", SessionUserIdType.Bigint).install();

    databaseManager = manager;
    sessions = new SessionManager(settings, new SessionDriverSource(container, settings), FrameworkEventDispatcher.withoutDispatcher());
});

beforeEach(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.adminExecuteRaw(`truncate "${harness.schemaName}"."sessions"`);
    await harness.adminExecute(
        `insert into "${harness.schemaName}"."sessions" (id, token_hash, user_id, payload, created_at, last_activity_at, expires_at) `
        + "values ($1::uuid, $2, 42, '{}'::jsonb, to_timestamp($3::double precision / 1000), to_timestamp($3::double precision / 1000), "
        + "to_timestamp($3::double precision / 1000) + interval '30 days')",
        [Bun.randomUUIDv7(), SessionToken.issue().hash, NOW.toEpochMilliseconds()]
    );
});

afterAll(async () =>
{
    await databaseManager?.shutdown();
    await harness.stop();
});

describe("no session write inside a database transaction", () =>
{
    for (const connectionName of ["primary", "archive"] as const)
    {
        liveTest(`each of the manager's writes is refused inside a transaction on ${connectionName === "primary" ? "the session's own" : "another"} connection, naming what it was asked to do, and the transaction can still commit`, async () =>
        {
            const { databaseManager: manager, sessions: sessionManager } = opened();

            await manager.connection(connectionName).transaction(async () =>
            {
                for (const [operation, write] of WRITES)
                {
                    const refusal = await FailureCapture.rejection(async () => await write(sessionManager), SessionInTransactionError);

                    expect([operation, refusal.operation]).toEqual([operation, operation]);
                }
            });

            expect(await storedCount()).toBe(1);
        });
    }

    liveTest("inside a transaction holding the session's row locked, a revocation is refused at once rather than waiting on that lock for ever", async () =>
    {
        const { databaseManager: manager, sessions: sessionManager } = opened();
        const startedAtMs = performance.now();

        await manager.connection().transaction(async () =>
        {
            await manager.connection().write.select("select id from sessions where user_id = 42 for update");
            await FailureCapture.rejection(async () => await sessionManager.revokeAllForUser(42), SessionInTransactionError);
        });

        expect(performance.now() - startedAtMs).toBeLessThan(2_000);
        expect(await storedCount()).toBe(1);
    });

    liveTest("outside any transaction the same writes run", async () =>
    {
        expect(await opened().sessions.revokeAllForUser(42)).toBe(1);
        expect(await storedCount()).toBe(0);
    });
});
