import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { ConnectionFailedError } from "@voltis/modules/Database/Errors/ConnectionFailedError";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { QueryExecutionError } from "@voltis/modules/Database/Errors/QueryExecutionError";
import { StatementTimeoutError } from "@voltis/modules/Database/Errors/StatementTimeoutError";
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

/**
 * A real, valid CA certificate that has signed NOTHING — the
 * deterministic wrong trust anchor for the verify-full rejection
 * case. Committed as a fixture (self-signed, CN names its purpose,
 * expires 2126); its private key was discarded at generation.
 */
const WRONG_TRUST_ANCHOR_PEM = `-----BEGIN CERTIFICATE-----
MIIBtTCCAVugAwIBAgIUe4bJAnzoW33OnST94uhhBKO1QjUwCgYIKoZIzj0EAwIw
LzEtMCsGA1UEAwwkVm9sdGlzIExpdmUtU3VpdGUgV3JvbmcgVHJ1c3QgQW5jaG9y
MCAXDTI2MDgyMTA5MjQxOVoYDzIxMjYwNzI4MDkyNDE5WjAvMS0wKwYDVQQDDCRW
b2x0aXMgTGl2ZS1TdWl0ZSBXcm9uZyBUcnVzdCBBbmNob3IwWTATBgcqhkjOPQIB
BggqhkjOPQMBBwNCAAQivzxZWJXwlO5r60vbh2n/sbU5Yeh+pHrzZgyCMGYsYL9P
UY5xCeNTcRihJ8k6pUWP21uM0k0uhowPvmUGYxm2o1MwUTAdBgNVHQ4EFgQU0Y24
hHYGpYYqVE5+y8L7aB5ZYxYwHwYDVR0jBBgwFoAU0Y24hHYGpYYqVE5+y8L7aB5Z
YxYwDwYDVR0TAQH/BAUwAwEB/zAKBggqhkjOPQQDAgNIADBFAiEA469lpeyEVos4
NB/5oo/QGvr0TCh1Lkafn5gvNxGVwlQCIFy3bAK9S5/+nLrupjSgCRsu3pFaaH6J
mesDKxcLvQyk
-----END CERTIFICATE-----
`;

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

    liveTest("statementTimeoutMs is applied server-side and cancels a runaway query as StatementTimeoutError — a QUERY failure the connection survives", async () => {
        await withSession({ statementTimeoutMs: 100 }, async (connection) =>
        {
            expect(await currentSetting(connection, "statement_timeout")).toBe("100ms");

            const reason = await captureRejection(() =>
                connection.execute({ text: "select pg_sleep(0.5)", parameters: [] })
            );

            // 57014 arrives as plain ERROR severity and is typed
            // StatementTimeoutError — a cancelled statement is a query
            // failure the QueryExecutionError family still matches,
            // never a lost connection. The CLASS is pinned beside the
            // state, so a caller can catch a cancellation by name
            // rather than by comparing a string.
            expect(reason).toBeInstanceOf(StatementTimeoutError);
            expect(reason).toBeInstanceOf(QueryExecutionError);
            expect((reason as StatementTimeoutError).code).toBe("database-statement-timeout");
            expect((reason as QueryExecutionError).sqlState).toBe("57014");

            const afterCancel = await connection.execute({ text: "select 1 as still_alive", parameters: [] });
            expect(afterCancel.rows[0]?.["still_alive"]).toBe(1);
        });
    });

    liveTest("a bound value that IS a connection phrase stays a QUERY failure with its SQLSTATE — the healthy connection survives", async () => {
        await withSession({}, async (connection) =>
        {
            // The server quotes the offending BOUND VALUE in the 22P02
            // primary message, and the value chosen here is pg's own
            // socket-loss phrase. If message text ever steered
            // classification again, this request would read as a lost
            // connection — destroying the SQLSTATE and evicting a
            // healthy pooled session on every hit.
            const reason = await captureRejection(() =>
                connection.execute({
                    text: "select $1::int as forced",
                    parameters: ["Connection terminated"],
                })
            );

            expect(reason).toBeInstanceOf(QueryExecutionError);
            const queryFailure = reason as QueryExecutionError;
            expect(queryFailure.sqlState).toBe("22P02");

            // The documented pass-through, pinned against the real
            // server: Postgres itself quotes the literal in its
            // primary message, while Voltis appends only the count.
            expect(queryFailure.message).toContain('"Connection terminated"');
            expect(queryFailure.message).toContain("(values withheld by Voltis)");

            const afterFailure = await connection.execute({ text: "select 1 as still_alive", parameters: [] });
            expect(afterFailure.rows[0]?.["still_alive"]).toBe(1);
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

    // TODO: the two cases below cover the postures the dev server's
    // self-signed certificate can prove: 'require' succeeding and
    // 'verify-full' REJECTING a chain the supplied ca did not sign
    // (where the runtime verifies — see the Bun-on-linux note on the
    // case itself). The verification SUCCESS paths ('verify-ca' /
    // 'verify-full' passing against a CA we supply via ssl.ca,
    // hostname matching included) and mutual TLS need a Postgres
    // provisioned with proper certificates — a dedicated
    // TLS-configured server or cert provisioning in the dev
    // container. Add those cases when that server exists.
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

    liveTest("ssl 'verify-full' with a ca that did not sign the server's certificate — rejection where the runtime verifies, the pinned Bun gap on linux", async () => {
        // The explicit ca REPLACES the runtime's default trust store
        // (node:tls semantics), so a verifying runtime must reject
        // the server's self-signed chain here regardless of what the
        // machine's own store trusts.
        //
        // Bun 1.3.14 on LINUX does not enforce that verification on
        // the socket-upgrade path pg uses: wrong ca, verify-ca, and
        // even a hostname mismatch all connect anyway, while the same
        // Bun on macOS rejects them correctly. The fork below pins
        // BOTH truths platform-by-platform, so this case fails loud
        // the moment Bun starts verifying on linux — the signal to
        // delete the carve-out and assert rejection everywhere.
        //
        // TODO(VOLT-448): Bun 1.4 is out and plausibly carries the
        // fix — explore upgrading. Once the container run of the
        // live suite fails on this case (a verifying runtime),
        // delete the linux fork so the rejection is asserted on
        // every platform.
        let observedOutcome: "rejected" | "resolved" = "rejected";
        let observedReason: unknown = null;

        try
        {
            const connection = await harness.openConnection({
                ssl: { mode: SslMode.VerifyFull, ca: { pem: WRONG_TRUST_ANCHOR_PEM } },
            });
            observedOutcome = "resolved";
            await connection.close();
        }
        catch (thrown)
        {
            observedReason = thrown;
        }

        if (process.platform === "linux")
        {
            expect(observedOutcome).toBe("resolved");
        }
        else
        {
            expect(observedOutcome).toBe("rejected");
            expect(observedReason).toBeInstanceOf(ConnectionFailedError);
            // The TLS layer's own wording, spelled as Node emits it:
            // the self-signed certificate has no chain to the
            // supplied anchor.
            expect((observedReason as ConnectionFailedError).message).toContain("self signed certificate");
        }
    });

    liveTest("ssl 'require' WITH a ca verifies the chain — libpq's sslmode=require + sslrootcert upgrade, with the same pinned Bun gap on linux", async () => {
        // A trust anchor under 'require' upgrades it to verify-ca
        // semantics, so a chain the anchor did not sign must reject
        // exactly like the verify-full case above — and it shares that
        // case's VOLT-448 platform fork: delete this fork together with
        // the one above when the container run fails on a verifying
        // runtime.
        let observedOutcome: "rejected" | "resolved" = "rejected";
        let observedReason: unknown = null;

        try
        {
            const connection = await harness.openConnection({
                ssl: { mode: SslMode.Require, ca: { pem: WRONG_TRUST_ANCHOR_PEM } },
            });
            observedOutcome = "resolved";
            await connection.close();
        }
        catch (thrown)
        {
            observedReason = thrown;
        }

        if (process.platform === "linux")
        {
            expect(observedOutcome).toBe("resolved");
        }
        else
        {
            expect(observedOutcome).toBe("rejected");
            expect(observedReason).toBeInstanceOf(ConnectionFailedError);
            expect((observedReason as ConnectionFailedError).message).toContain("self signed certificate");
        }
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
