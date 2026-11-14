import { describe, expect, test } from "bun:test";

import { AfterCommitHookFailureMode } from "@voltis/modules/Database/Types/AfterCommitHookFailureMode";
import { ConnectionPool } from "@voltis/modules/Database/Pool/ConnectionPool";
import { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import { ConnectionSideConfigMerger } from "@voltis/modules/Database/Internal/ConnectionSideConfigMerger";
import { FakeDriverConnection } from "@voltis/modules/Testing/Internal/Database/FakeDriverConnection";
import { PooledConnection } from "@voltis/modules/Database/Pool/PooledConnection";
import { ProgrammedConnectionFactory } from "@voltis/modules/Testing/Internal/Database/ProgrammedConnectionFactory";
import { TransactionScope } from "@voltis/modules/Database/Transactions/TransactionScope";
import { TransactionSession } from "@voltis/modules/Database/Transactions/TransactionSession";
import { TransactionRunnerTestFactory } from "@voltis/modules/Testing/Internal/Database/TransactionRunnerTestFactory";
import type { DatabaseConnectionConfig } from "@voltis/modules/Database/Config/DatabaseConfig";

const POOL_CONFIG_ENTRY: DatabaseConnectionConfig = {
    driver: "postgres",
    host: "scope-unit.internal",
    database: "app_db",
    username: "app_user",
};

/** A minimal live session — the scope stores and filters these; nothing here executes SQL. */
function buildSession(connectionName: string): TransactionSession
{
    const factory = new ProgrammedConnectionFactory();
    const pool = new ConnectionPool(
        connectionName,
        ConnectionSide.Write,
        ConnectionSideConfigMerger.resolvePoolConfig(POOL_CONFIG_ENTRY, ConnectionSide.Write),
        factory.factory,
        () => undefined
    );

    return new TransactionSession({
        connectionName,
        pool,
        pooledConnection: new PooledConnection(new FakeDriverConnection(), 0),
        side: ConnectionSide.Write,
        beginModes: {
            isolation: null,
            readOnly: false,
            deferrable: false,
            statementTimeoutMs: null,
            lockTimeoutMs: null,
            idleInTransactionTimeoutMs: null,
        },
        afterCommitHookFailureMode: AfterCommitHookFailureMode.Log,
        slowQueryThresholdMs: null,
        runner: TransactionRunnerTestFactory.forWritePool(connectionName, pool),
    });
}

describe("TransactionScope", () => {
    describe("ambient visibility", () => {
        test("outside any scope, no connection name has an active session", () => {
            expect(TransactionScope.activeSessionFor("primary")).toBe(null);
        });

        test("inside runWithSession, the session is active for ITS connection name only", () => {
            const primarySession = buildSession("primary");

            TransactionScope.runWithSession("primary", primarySession, () =>
            {
                expect(TransactionScope.activeSessionFor("primary")).toBe(primarySession);
                expect(TransactionScope.activeSessionFor("analytics")).toBe(null);
            });
        });

        test("the scope ends with the callback — after it returns, the name reads empty again", () => {
            const primarySession = buildSession("primary");

            TransactionScope.runWithSession("primary", primarySession, () => undefined);

            expect(TransactionScope.activeSessionFor("primary")).toBe(null);
        });

        test("the callback's return value passes through unchanged, promises included", async () => {
            const primarySession = buildSession("primary");

            const syncValue = TransactionScope.runWithSession("primary", primarySession, () => "through");
            const asyncValue = await TransactionScope.runWithSession("primary", primarySession, async () => 42);

            expect(syncValue).toBe("through");
            expect(asyncValue).toBe(42);
        });

        test("a SETTLED session is never returned — a lazy consumer outliving its transaction must fall back to pooled work", async () => {
            const primarySession = buildSession("primary");

            await TransactionScope.runWithSession("primary", primarySession, async () =>
            {
                expect(TransactionScope.activeSessionFor("primary")).toBe(primarySession);

                // Settle WITHOUT a terminal statement — the connection is
                // conceptually gone; the map entry still exists but the
                // active read must now refuse it.
                await primarySession.settleWith(null, "rolled back");

                expect(TransactionScope.activeSessionFor("primary")).toBe(null);
            });
        });
    });

    describe("scoping is the async SUBTREE, never the request", () => {
        test("a transaction in one Promise.all branch is invisible to its concurrent sibling", async () => {
            const primarySession = buildSession("primary");
            let gateOpened: () => void = () => undefined;
            const insideGate = new Promise<void>((resolve) => { gateOpened = resolve; });
            const observations: Record<string, TransactionSession | null> = {};

            await Promise.all([
                TransactionScope.runWithSession("primary", primarySession, async () =>
                {
                    observations["insideBranch"] = TransactionScope.activeSessionFor("primary");
                    gateOpened();
                    await new Promise((resolve) => setTimeout(resolve, 5));
                }),
                (async () =>
                {
                    await insideGate;

                    // The transaction branch is mid-flight RIGHT NOW —
                    // this sibling still reads no ambient session.
                    observations["siblingBranch"] = TransactionScope.activeSessionFor("primary");
                })(),
            ]);

            expect(observations["insideBranch"]).toBe(primarySession);
            expect(observations["siblingBranch"]).toBe(null);
        });

        test("nesting on a DIFFERENT connection name extends the map without clobbering the outer entry", () => {
            const primarySession = buildSession("primary");
            const analyticsSession = buildSession("analytics");

            TransactionScope.runWithSession("primary", primarySession, () =>
            {
                TransactionScope.runWithSession("analytics", analyticsSession, () =>
                {
                    expect(TransactionScope.activeSessionFor("primary")).toBe(primarySession);
                    expect(TransactionScope.activeSessionFor("analytics")).toBe(analyticsSession);
                });

                // The inner scope died with its callback; the outer holds.
                expect(TransactionScope.activeSessionFor("primary")).toBe(primarySession);
                expect(TransactionScope.activeSessionFor("analytics")).toBe(null);
            });
        });

        test("the ambient map follows awaits — the session is visible after resuming from a timer", async () => {
            const primarySession = buildSession("primary");

            await TransactionScope.runWithSession("primary", primarySession, async () =>
            {
                await new Promise((resolve) => setTimeout(resolve, 1));

                expect(TransactionScope.activeSessionFor("primary")).toBe(primarySession);
            });
        });
    });

    describe("the sessions the calling code runs in, settled or not", () => {
        test("sessionFor() keeps a settled session the calling code still runs in, which activeSessionFor() no longer returns", async () => {
            const primarySession = buildSession("primary");

            await TransactionScope.runWithSession("primary", primarySession, async () =>
            {
                await primarySession.settleWith(null, "committed");

                expect(TransactionScope.sessionFor("primary")).toBe(primarySession);
                expect(TransactionScope.activeSessionFor("primary")).toBe(null);
                expect(TransactionScope.sessionFor("analytics")).toBe(null);
            });

            expect(TransactionScope.sessionFor("primary")).toBe(null);
        });

        test("innermostSession() is the session entered last, settled or not, where innermostActiveSession() skips a settled one", async () => {
            const primarySession = buildSession("primary");
            const analyticsSession = buildSession("analytics");

            expect(TransactionScope.innermostSession()).toBe(null);

            await TransactionScope.runWithSession("primary", primarySession, async () =>
            {
                await TransactionScope.runWithSession("analytics", analyticsSession, async () =>
                {
                    await analyticsSession.settleWith(null, "rolled back");

                    expect(TransactionScope.innermostSession()).toBe(analyticsSession);
                    expect(TransactionScope.innermostActiveSession()).toBe(primarySession);
                });
            });
        });

        test("a connection entered again, once its transaction has settled, moves to the end with its new session, so it is the innermost", async () => {
            const firstPrimarySession = buildSession("primary");
            const analyticsSession = buildSession("analytics");
            const secondPrimarySession = buildSession("primary");

            await TransactionScope.runWithSession("primary", firstPrimarySession, async () =>
            {
                await TransactionScope.runWithSession("analytics", analyticsSession, async () =>
                {
                    await analyticsSession.settleWith(null, "committed");
                    await firstPrimarySession.settleWith(null, "committed");

                    TransactionScope.runWithSession("primary", secondPrimarySession, () =>
                    {
                        expect([...TransactionScope.currentMap().keys()]).toEqual(["analytics", "primary"]);
                        expect(TransactionScope.sessionFor("primary")).toBe(secondPrimarySession);
                        expect(TransactionScope.innermostSession()).toBe(secondPrimarySession);
                    });
                });
            });
        });

        // Regression: a map keeps a key's first position when the key is
        // set again, so a connection entered again stayed ahead of the
        // transaction it was entered inside, which then read as innermost.
        test("a connection entered again inside a live transaction on another one moves to the end, so it is the innermost live session, not the transaction it was entered inside", async () => {
            const firstPrimarySession = buildSession("primary");
            const analyticsSession = buildSession("analytics");
            const secondPrimarySession = buildSession("primary");

            await TransactionScope.runWithSession("primary", firstPrimarySession, async () =>
            {
                await firstPrimarySession.settleWith(null, "committed");

                await TransactionScope.runWithSession("analytics", analyticsSession, async () =>
                {
                    TransactionScope.runWithSession("primary", secondPrimarySession, () =>
                    {
                        expect([...TransactionScope.currentMap().keys()]).toEqual(["analytics", "primary"]);
                        expect(TransactionScope.innermostActiveSession()).toBe(secondPrimarySession);
                    });
                });
            });
        });
    });

    describe("settledSessionLeftRunningBy(): the settled transaction the calling code was left running by", () => {
        test("is null outside every transaction, and inside live ones", async () => {
            const primarySession = buildSession("primary");
            const analyticsSession = buildSession("analytics");

            expect(TransactionScope.settledSessionLeftRunningBy()).toBe(null);

            await TransactionScope.runWithSession("primary", primarySession, async () =>
            {
                await TransactionScope.runWithSession("analytics", analyticsSession, async () =>
                {
                    expect(TransactionScope.settledSessionLeftRunningBy()).toBe(null);
                });
            });
        });

        test("is the settled session the map holds, though the calling code has since entered a live one on another connection", async () => {
            const primarySession = buildSession("primary");
            const analyticsSession = buildSession("analytics");

            await TransactionScope.runWithSession("primary", primarySession, async () =>
            {
                await primarySession.settleWith(null, "rolled back");

                await TransactionScope.runWithSession("analytics", analyticsSession, async () =>
                {
                    expect(TransactionScope.innermostSession()).toBe(analyticsSession);
                    expect(TransactionScope.settledSessionLeftRunningBy()).toBe(primarySession);
                });
            });
        });

        test("is the settled session a new one on the same connection took the place of, which the map no longer shows", async () => {
            const firstPrimarySession = buildSession("primary");
            const secondPrimarySession = buildSession("primary");

            await TransactionScope.runWithSession("primary", firstPrimarySession, async () =>
            {
                await firstPrimarySession.settleWith(null, "rolled back");

                await TransactionScope.runWithSession("primary", secondPrimarySession, async () =>
                {
                    expect([...TransactionScope.currentMap().values()]).toEqual([secondPrimarySession]);
                    expect(TransactionScope.settledSessionLeftRunningBy()).toBe(firstPrimarySession);
                });
            });
        });

        test("keeps a replaced session through a later one on another connection, and leaves it behind when the calling code leaves", async () => {
            const firstPrimarySession = buildSession("primary");
            const secondPrimarySession = buildSession("primary");
            const analyticsSession = buildSession("analytics");

            await TransactionScope.runWithSession("primary", firstPrimarySession, async () =>
            {
                await firstPrimarySession.settleWith(null, "committed");

                await TransactionScope.runWithSession("primary", secondPrimarySession, async () =>
                {
                    await TransactionScope.runWithSession("analytics", analyticsSession, async () =>
                    {
                        expect(TransactionScope.settledSessionLeftRunningBy()).toBe(firstPrimarySession);
                    });
                });
            });

            expect(TransactionScope.settledSessionLeftRunningBy()).toBe(null);
        });

        test("prefers a settled session the map still holds over one replaced earlier, the map's being entered later", async () => {
            const firstPrimarySession = buildSession("primary");
            const secondPrimarySession = buildSession("primary");

            await TransactionScope.runWithSession("primary", firstPrimarySession, async () =>
            {
                await firstPrimarySession.settleWith(null, "committed");

                await TransactionScope.runWithSession("primary", secondPrimarySession, async () =>
                {
                    await secondPrimarySession.settleWith(null, "rolled back");

                    expect(TransactionScope.settledSessionLeftRunningBy()).toBe(secondPrimarySession);
                });
            });
        });
    });

    describe("the cross-bundle storage contract", () => {
        test("the ALS instance lives on globalThis under the registry-keyed symbol — every bundle copy shares one scope", () => {
            // Touch the storage so the lazily-created box exists.
            TransactionScope.currentMap();

            const storageBox = (globalThis as Record<PropertyKey, unknown>)[
                Symbol.for("voltis.framework.TransactionScope.storage")
            ];

            expect(storageBox).toBeDefined();
        });

        test("the carrier declares its minification-safe displayName", () => {
            expect(TransactionScope.displayName).toBe("TransactionScope");
        });
    });
});
