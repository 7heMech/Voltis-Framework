import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { ConnectionFailedError } from "@voltis/modules/Database/Errors/ConnectionFailedError";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { QueryExecutionError } from "@voltis/modules/Database/Errors/QueryExecutionError";
import { SslMode } from "@voltis/modules/Database/Types/SslMode";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import type { ConnectionSideConfig } from "@voltis/modules/Database/Config/DatabaseConfig";
import type { DriverConnection } from "@voltis/modules/Database/Drivers/DriverConnection";

/**
 * Session establishment against the real server: scram auth, the
 * startup-packet pins (client_encoding, application_name,
 * statement_timeout), search_path quoting, connect-failure
 * redaction, and the TLS postures the dev container's self-signed
 * certificate makes provable (plaintext default, encrypted under
 * 'require', rejected under 'verify-full').
 *
 * Runs only under the open gate (`bun run test:database:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness();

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

async function withSession(
    overrides: ConnectionSideConfig,
    useConnection: (connection: DriverConnection) => Promise<void>
): Promise<void>
{
    const connection = await harness.openConnection(overrides);

    try
    {
        await useConnection(connection);
    }
    finally
    {
        await connection.close();
    }
}

async function currentSetting(connection: DriverConnection, settingName: string): Promise<string>
{
    const result = await connection.execute({
        text: "select current_setting($1) as setting_value",
        parameters: [settingName],
    });

    return String(result.rows[0]?.["setting_value"]);
}

async function captureRejection(consume: () => Promise<unknown>): Promise<unknown>
{
    try
    {
        await consume();
    }
    catch (thrown)
    {
        return thrown;
    }

    throw new Error("expected the call to reject, but it resolved");
}

describe("PostgresDriver session establishment against voltis_test", () => {
    liveTest("connects via scram as the expected role, and the plaintext dev link reports isEncrypted() false", async () => {
        await withSession({}, async (connection) =>
        {
            const identity = await connection.execute({
                text: "select current_user as user_name, current_database() as database_name",
                parameters: [],
            });

            expect(identity.rows[0]?.["user_name"]).toBe(LiveDatabaseHarness.USERNAME);
            expect(identity.rows[0]?.["database_name"]).toBe(LiveDatabaseHarness.DATABASE_NAME);
            expect(connection.isEncrypted()).toBe(false);
        });
    });

    liveTest("the startup packet pins client_encoding UTF8 and the configured application_name; timeout and search_path stay server-default when unconfigured", async () => {
        await withSession({ applicationName: "voltis-live-session-pin" }, async (connection) =>
        {
            expect(await currentSetting(connection, "client_encoding")).toBe("UTF8");
            expect(await currentSetting(connection, "application_name")).toBe("voltis-live-session-pin");
            expect(await currentSetting(connection, "statement_timeout")).toBe("0");
            // No searchPath configured → the driver leaves the
            // server's own default untouched.
            expect(await currentSetting(connection, "search_path")).toBe('"$user", public');
        });
    });

    liveTest("an unset applicationName falls back to the app-name default, visible to ops in pg_stat_activity", async () => {
        await withSession({}, async (connection) =>
        {
            expect(await currentSetting(connection, "application_name")).toBe("voltis-live-tests");

            const visibleToOps = await harness.adminExecute(
                "select count(*) as session_count from pg_stat_activity where application_name = $1",
                ["voltis-live-tests"]
            );

            // count(*) is int8 — it arrives as a STRING by the pinned
            // type map, precision-honest even for counters.
            expect(visibleToOps.rows[0]?.["session_count"]).toBe("1");
        });
    });

    liveTest("statementTimeoutMs is applied server-side and cancels a runaway query as a QUERY failure the connection survives", async () => {
        await withSession({ statementTimeoutMs: 100 }, async (connection) =>
        {
            expect(await currentSetting(connection, "statement_timeout")).toBe("100ms");

            const reason = await captureRejection(() =>
                connection.execute({ text: "select pg_sleep(0.5)", parameters: [] })
            );

            // 57014 arrives as plain ERROR severity: a cancelled
            // statement is a query failure, never a lost connection.
            expect(reason).toBeInstanceOf(QueryExecutionError);
            expect((reason as QueryExecutionError).sqlState).toBe("57014");

            const afterCancel = await connection.execute({ text: "select 1 as still_alive", parameters: [] });
            expect(afterCancel.rows[0]?.["still_alive"]).toBe(1);
        });
    });

    liveTest("search_path applies with per-schema quoting — a schema named weird\"schema resolves first", async () => {
        await harness.adminExecuteRaw('create schema "weird""schema"');

        await withSession({ searchPath: ['weird"schema', "public"] }, async (connection) =>
        {
            expect(String((await connection.execute({
                text: "select current_schema() as schema_name",
                parameters: [],
            })).rows[0]?.["schema_name"])).toBe('weird"schema');

            // Unqualified DDL lands in the first search_path schema —
            // the functional proof the SET took effect.
            await connection.executeRaw("create table voltis_live_search_probe (id int)");

            const placedIn = await harness.adminExecute(
                "select table_schema from information_schema.tables where table_name = $1",
                ["voltis_live_search_probe"]
            );
            expect(placedIn.rows[0]?.["table_schema"]).toBe('weird"schema');
        });
    });

    liveTest("a nonexistent schema in search_path does NOT fail the connect — SET search_path is lenient by server design", async () => {
        // This pins WHY the driver's close-on-setup-failure guard has
        // no reachable live trigger against a healthy server: the SET
        // only errors on connection-level failures, which cannot be
        // induced deterministically from outside.
        await withSession({ searchPath: ["voltis_live_no_such_schema"] }, async (connection) =>
        {
            const probe = await connection.execute({ text: "select 1 as connected", parameters: [] });

            expect(probe.rows[0]?.["connected"]).toBe(1);
        });
    });

    liveTest("a refused socket fails as ConnectionFailedError with the target redacted — the password never appears", async () => {
        const reason = await captureRejection(() =>
            harness.openConnection({ port: 1, password: "live-secret-password" })
        );

        expect(reason).toBeInstanceOf(ConnectionFailedError);

        const failure = reason as ConnectionFailedError;
        expect(failure.message).toContain(`voltis:***@localhost:1/${LiveDatabaseHarness.DATABASE_NAME}`);
        expect(failure.message).not.toContain("live-secret-password");
    });

    liveTest("a scram auth failure fails as ConnectionFailedError, redacted, with the server's 28P01 in the cause", async () => {
        const reason = await captureRejection(() =>
            harness.openConnection({ password: "wrong-live-password" })
        );

        expect(reason).toBeInstanceOf(ConnectionFailedError);

        const failure = reason as ConnectionFailedError;
        expect(failure.message).toContain("voltis:***@");
        expect(failure.message).not.toContain("wrong-live-password");
        expect((failure.cause as { code?: string }).code).toBe("28P01");
    });

    liveTest("ssl 'require' negotiates TLS against the server's self-signed certificate — encrypt without verifying, isEncrypted() true", async () => {
        // The dev container's Postgres ships ssl=on with the Debian
        // snakeoil self-signed certificate, which is exactly the
        // posture 'require' exists for: the link encrypts, the chain
        // is deliberately not checked.
        const connection = await harness.openConnection({ ssl: { mode: SslMode.Require } });

        try
        {
            expect(connection.isEncrypted()).toBe(true);

            const probe = await connection.execute({ text: "select 1 as over_tls", parameters: [] });
            expect(probe.rows[0]?.["over_tls"]).toBe(1);
        }
        finally
        {
            await connection.close();
        }
    });

    liveTest("ssl 'verify-full' rejects the self-signed chain as ConnectionFailedError — verification has real teeth", async () => {
        const reason = await captureRejection(() =>
            harness.openConnection({ ssl: { mode: SslMode.VerifyFull } })
        );

        expect(reason).toBeInstanceOf(ConnectionFailedError);
        // The TLS layer's own wording, spelled as Node emits it.
        expect((reason as ConnectionFailedError).message).toContain("self signed certificate");
    });

    liveTest("executeRaw multi-statement text executes EVERY statement — proven by effect, not just settlement", async () => {
        await withSession({}, async (connection) =>
        {
            await connection.executeRaw(
                "create table voltis_live_raw_effect (id int); "
                + "insert into voltis_live_raw_effect values (1); "
                + "insert into voltis_live_raw_effect values (2);"
            );

            const rowCount = await connection.execute({
                text: "select count(*) as row_count from voltis_live_raw_effect",
                parameters: [],
            });

            expect(rowCount.rows[0]?.["row_count"]).toBe("2");
        });
    });
});
