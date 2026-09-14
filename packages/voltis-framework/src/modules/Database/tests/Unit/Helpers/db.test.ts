import { afterEach, describe, expect, test } from "bun:test";

import { DB } from "@voltis/modules/Database/DB";
import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import { makePaginationSettings } from "@voltis/modules/Testing/Internal/Pagination/PaginationTestServices";
import { FakeDriver } from "@voltis/modules/Testing/Internal/Database/FakeDriver";
import { GlobalServiceNotBoundError } from "@voltis/modules/Container/GlobalSlots/Errors/GlobalServiceNotBoundError";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { db } from "@voltis/modules/Database/Helpers/db";
import {
    resetGlobalDatabaseManager,
    setGlobalDatabaseManager,
} from "@voltis/modules/Database/Internal/GlobalDatabaseManagerAccessor";
import type { DatabaseConfigShape } from "@voltis/modules/Database/Config/DatabaseConfig";

const SINGLE_ENTRY_CONFIG: DatabaseConfigShape = {
    default: "primary",
    bootCheck: "off",
    connections: {
        primary: { driver: "postgres", host: "primary.internal", database: "app_db", username: "app_user" },
    },
};

function boundManager(): DatabaseManager
{
    const manager = new DatabaseManager(
        SINGLE_ENTRY_CONFIG,
        createTestServiceContainer(),
        "fallback-app",
        new FakeDriver(),
        makePaginationSettings()
    );

    setGlobalDatabaseManager(manager);

    return manager;
}

describe("db() helper", () => {
    afterEach(() =>
    {
        resetGlobalDatabaseManager();
    });

    test("db() and DB.connection() hand out the SAME cached default connection — two spellings, one object", () => {
        const manager = boundManager();

        expect(db()).toBe(manager.connection());
        expect(db()).toBe(DB.connection());
    });

    test("a name passes through to the manager's cache", () => {
        const manager = boundManager();

        expect(db("primary")).toBe(manager.connection("primary"));
    });

    test("unbound use fails loud with the boot hint", () => {
        let observedFailure: unknown = null;

        try
        {
            db();
        }
        catch (thrown)
        {
            observedFailure = thrown;
        }

        expect(observedFailure).toBeInstanceOf(GlobalServiceNotBoundError);
        expect((observedFailure as Error).message).toContain("config/database.ts");
    });
});
