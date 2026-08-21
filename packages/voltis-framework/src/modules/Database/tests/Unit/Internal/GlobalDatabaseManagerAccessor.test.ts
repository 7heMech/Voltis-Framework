import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { GlobalServiceNotBoundError } from "@voltis/modules/Container/GlobalSlots/Errors/GlobalServiceNotBoundError";
import { resetFrameworkGlobals } from "@voltis/modules/Testing/Internal/System/FrameworkGlobalsReset";
import {
    getGlobalDatabaseManager,
    hasGlobalDatabaseManager,
    resetGlobalDatabaseManager,
    setGlobalDatabaseManager,
} from "@voltis/modules/Database/Internal/GlobalDatabaseManagerAccessor";
import type { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";

// A bare stub — the accessor only stores and returns the reference,
// so no real DatabaseManager is needed here.
const stubManager = { marker: "stub-manager" } as unknown as DatabaseManager;

describe("GlobalDatabaseManagerAccessor", () => {
    // Reset before AND after: the slot lives on globalThis under a
    // stable Symbol key, so a prior test file's binding could leak in
    // under Bun's shared-process execution.
    beforeEach(() =>
    {
        resetGlobalDatabaseManager();
    });
    afterEach(() =>
    {
        resetGlobalDatabaseManager();
    });

    describe("hasGlobalDatabaseManager", () => {
        test("reports false while nothing is bound, true once a manager is", () => {
            expect(hasGlobalDatabaseManager()).toBe(false);

            setGlobalDatabaseManager(stubManager);

            expect(hasGlobalDatabaseManager()).toBe(true);
        });
    });

    describe("getGlobalDatabaseManager", () => {
        test("returns the exact bound manager — identity, never a copy", () => {
            setGlobalDatabaseManager(stubManager);

            expect(getGlobalDatabaseManager()).toBe(stubManager);
        });

        test("unbound reads fail loud naming the consumer surface and the boot precondition", () => {
            let observedFailure: unknown = null;

            try
            {
                getGlobalDatabaseManager();
            }
            catch (thrown)
            {
                observedFailure = thrown;
            }

            expect(observedFailure).toBeInstanceOf(GlobalServiceNotBoundError);

            const failureMessage = (observedFailure as GlobalServiceNotBoundError).message;
            expect(failureMessage).toContain("DB.* / db() / DatabaseManager");
            expect(failureMessage).toContain("was used before the Database module finished its boot");
            expect(failureMessage).toContain("config/database.ts");
        });
    });

    describe("rebinding and reset", () => {
        test("a later bind replaces the earlier manager", () => {
            const replacementManager = { marker: "replacement" } as unknown as DatabaseManager;

            setGlobalDatabaseManager(stubManager);
            setGlobalDatabaseManager(replacementManager);

            expect(getGlobalDatabaseManager()).toBe(replacementManager);
        });

        test("reset unbinds — reads fail loud again", () => {
            setGlobalDatabaseManager(stubManager);
            resetGlobalDatabaseManager();

            expect(hasGlobalDatabaseManager()).toBe(false);
            expect(() => getGlobalDatabaseManager()).toThrow(GlobalServiceNotBoundError);
        });

        test("resetFrameworkGlobals() unbinds this slot — the one boot-isolation sweep covers the Database module", () => {
            // A slot missing from the sweep leaks state across test
            // files; this pins the wiring from the Database side.
            setGlobalDatabaseManager(stubManager);

            resetFrameworkGlobals();

            expect(hasGlobalDatabaseManager()).toBe(false);
        });
    });
});
