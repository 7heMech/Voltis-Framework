import { afterEach, describe, expect, test } from "bun:test";

import { DatabaseManagerTestWiring } from "@voltis/modules/Testing/Internal/Database/DatabaseManagerTestWiring";
import { DatabaseRequestState } from "@voltis/modules/Database/Internal/DatabaseRequestState";
import { EncryptionManager } from "@voltis/modules/Encryption/EncryptionManager";
import { FakeDriver } from "@voltis/modules/Testing/Internal/Database/FakeDriver";
import { Lifetime } from "@voltis/modules/Container/Types/Lifetime";
import { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { makeEncryptionManager } from "@voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers";
import type { DatabaseConfigShape } from "@voltis/modules/Database/Config/DatabaseConfig";
import type { DatabaseManagerTestWiringOptions, WiredDatabaseManager } from "@voltis/modules/Testing/Internal/Database/DatabaseManagerTestWiring";

/**
 * The one place the fake database and the live tier assemble a
 * `DatabaseManager`: the container it is wired over, and what it hands
 * the manager. What the manager then does with its settings belongs to
 * the suites that exercise them.
 */

// The manager logs its shutdown, which every case's teardown reaches.
ensureTestLoggerBootstrapped();

const PRIMARY_ONLY_CONFIG: DatabaseConfigShape = {
    default: "primary",
    bootCheck: "off",
    connections: {
        primary: { driver: "postgres", host: "primary.internal", database: "app_db", username: "app_user" },
    },
};

const builtManagers: WiredDatabaseManager[] = [];

function buildWiring(overrides: Partial<DatabaseManagerTestWiringOptions> = {}): WiredDatabaseManager
{
    const wired = DatabaseManagerTestWiring.build({
        databaseConfig: PRIMARY_ONLY_CONFIG,
        driver: new FakeDriver(),
        fallbackApplicationName: "wiring-tests",
        ...overrides,
    });

    builtManagers.push(wired);

    return wired;
}

afterEach(async () =>
{
    for (const wired of builtManagers.splice(0))
    {
        await wired.manager.shutdown();
    }
});

describe("DatabaseManagerTestWiring", () => {
    test("registers DatabaseRequestState request-scoped, so each request's store builds its own and keeps it", async () => {
        const { container } = buildWiring();
        const firstStore = new RequestScopedInstanceStore();
        const secondStore = new RequestScopedInstanceStore();

        const firstState = await container.resolve(DatabaseRequestState, firstStore);

        expect(container.findRegisteredLifetime(DatabaseRequestState)).toBe(Lifetime.REQUEST_SCOPED);
        expect(await container.resolve(DatabaseRequestState, firstStore)).toBe(firstState);
        expect(await container.resolve(DatabaseRequestState, secondStore)).not.toBe(firstState);
    });

    test("a request-state factory given builds each request's state", async () => {
        const builtStates: DatabaseRequestState[] = [];
        const { container } = buildWiring({
            requestStateFactory: (): DatabaseRequestState =>
            {
                const state = new DatabaseRequestState();

                builtStates.push(state);

                return state;
            },
        });

        const resolvedState = await container.resolve(DatabaseRequestState, new RequestScopedInstanceStore());

        expect(builtStates).toEqual([resolvedState]);
    });

    test("registers the encryption manager given, as a singleton the container hands back, and none otherwise", async () => {
        const encryptionManager = makeEncryptionManager();
        const encrypting = buildWiring({ encryptionManager: encryptionManager });
        const plain = buildWiring();

        expect(encrypting.container.findRegisteredLifetime(EncryptionManager)).toBe(Lifetime.SINGLETON);
        expect(await encrypting.container.resolve(EncryptionManager)).toBe(encryptionManager);
        expect(plain.container.findRegisteredLifetime(EncryptionManager)).toBeNull();
    });

    test("hands the manager the tree, the driver and the fallback application name", async () => {
        const driver = new FakeDriver();
        const { manager } = buildWiring({ driver: driver, fallbackApplicationName: "named-by-the-suite" });

        await manager.connection().select("select 1");

        expect(driver.recordedResolutions).toHaveLength(1);
        expect(driver.recordedResolutions[0]?.connectionName).toBe("primary");
        expect(driver.recordedResolutions[0]?.configuration.host).toBe("primary.internal");
        expect(driver.recordedResolutions[0]?.fallbackApplicationName).toBe("named-by-the-suite");
    });
});
