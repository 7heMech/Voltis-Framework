import { describe, expect, test } from "bun:test";

import { FakeDatabase } from "@voltis/modules/Testing/Internal/Database/FakeDatabase";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import type { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import type { DatabasePoolConfig } from "@voltis/modules/Database/Config/DatabaseConfig";
import type { FakeDriverConnection } from "@voltis/modules/Testing/Internal/Database/FakeDriverConnection";

ensureTestLoggerBootstrapped();

type HygieneHarness = {
    readonly manager: DatabaseManager;
    readonly connection: DatabaseConnection;
    readonly openedConnections: readonly FakeDriverConnection[];
    resetCountOf(connectionIndex: number): number;
};

/**
 * The end-to-end wiring: every statement runs through the real
 * compilers (whose lexer scan sets the session-state flag), the real
 * execution paths (which mark the pooled connection), and the real
 * pool release (which consults `resetSessionOnRelease`). The fake
 * driver's `sessionResetCount` is the observable.
 */
function buildHarness(poolConfig?: DatabasePoolConfig): HygieneHarness
{
    const database = FakeDatabase.create({
        ...(poolConfig === undefined ? {} : { primaryOverrides: { pool: poolConfig } }),
        fallbackApplicationName: "fallback-app",
        defaultResult: { rows: [{ answer: 1 }], affectedCount: 1 },
    });

    return {
        manager: database.manager,
        connection: database.manager.connection(),
        openedConnections: database.connections,
        resetCountOf: (connectionIndex: number): number =>
            database.connections[connectionIndex]?.sessionResetCount ?? -1,
    };
}

describe("session hygiene end to end — dirty tracking through the real execution paths", () => {
    describe("what marks a session dirty under the default auto mode", () => {
        test("a session-level SET through a verb triggers exactly one reset at release; the reads around it trigger none", async () => {
            const harness = buildHarness();

            await harness.connection.select("select before the set");
            expect(harness.resetCountOf(0)).toBe(0);

            await harness.connection.statement("set search_path to reporting");
            expect(harness.resetCountOf(0)).toBe(1);

            // Clean again: the record was cleared with the reset.
            await harness.connection.select("select after the set");
            expect(harness.resetCountOf(0)).toBe(1);
        });

        test("SET LOCAL does NOT trigger a reset — it reverts at transaction end by itself", async () => {
            const harness = buildHarness();

            await harness.connection.statement("set local statement_timeout = '5s'");

            expect(harness.resetCountOf(0)).toBe(0);
        });

        test("a temp table created through a tagged template dirties the session exactly like its raw twin", async () => {
            const harness = buildHarness();

            await harness.connection.sql`create temp table import_rows (id int)`;

            expect(harness.resetCountOf(0)).toBe(1);
        });

        test("unsafeRaw is an always-dirty surface — its script's session effects are unscannable", async () => {
            const harness = buildHarness();

            await harness.connection.unsafeRaw("select 1");

            expect(harness.resetCountOf(0)).toBe(1);
        });

        test("a non-atomic batch is an always-dirty surface — resetting once when its held connection releases", async () => {
            const harness = buildHarness();

            await harness.connection.batch(
                [
                    ["create the temp table"],
                    ["fill the temp table"],
                ],
                { atomic: false }
            );

            expect(harness.resetCountOf(0)).toBe(1);
        });

        test("a temp table created inside a COMMITTED transaction outlives it — the reset follows the transaction's release", async () => {
            const harness = buildHarness();

            await harness.connection.transaction(async (transaction) =>
            {
                await transaction.statement("create temp table staged (id int)");
            });

            expect(harness.resetCountOf(0)).toBe(1);
        });

        test("a transaction using only the timeout OPTIONS stays clean — the begin recipe's set_config(…, true) is transaction-scoped", async () => {
            const harness = buildHarness();

            await harness.connection.transaction(async (transaction) =>
            {
                await transaction.insert("insert inside");
            }, { isolation: "serializable", statementTimeoutMs: 5_000, lockTimeoutMs: 1_000 });

            expect(harness.resetCountOf(0)).toBe(0);
        });
    });

    describe("the configured modes", () => {
        test('"always" resets clean traffic too — every release pays the round trip', async () => {
            const harness = buildHarness({ resetSessionOnRelease: "always" });

            await harness.connection.select("select something");
            await harness.connection.select("select something else");

            expect(harness.resetCountOf(0)).toBe(2);
        });

        test('"off" never resets — even an unsafeRaw script releases without hygiene', async () => {
            const harness = buildHarness({ resetSessionOnRelease: "off" });

            await harness.connection.unsafeRaw("select 1");

            expect(harness.resetCountOf(0)).toBe(0);
        });
    });
});
