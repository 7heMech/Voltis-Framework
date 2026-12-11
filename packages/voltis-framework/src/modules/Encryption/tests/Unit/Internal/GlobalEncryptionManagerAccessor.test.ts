import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { GlobalServiceNotBoundError } from "#voltis/modules/Container/GlobalSlots/Errors/GlobalServiceNotBoundError";
import type { EncryptionManager } from "#voltis/modules/Encryption/EncryptionManager";
import {
    getGlobalEncryptionManager,
    hasGlobalEncryptionManager,
    resetGlobalEncryptionManager,
    setGlobalEncryptionManager,
} from "#voltis/modules/Encryption/Internal/GlobalEncryptionManagerAccessor";
import { makeEncryptionManager } from "#voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers";

describe("GlobalEncryptionManagerAccessor (cross-bundle global slot)", () =>
{
    // The accessor lives on `globalThis` and therefore persists
    // across test files within the same Bun process. Reset both
    // before AND after every test so test order across files
    // cannot leak state into these "initial state" assertions.
    beforeEach(() =>
    {
        resetGlobalEncryptionManager();
    });

    afterEach(() =>
    {
        resetGlobalEncryptionManager();
    });

    describe("initial state", () =>
    {
        test("hasGlobalEncryptionManager returns false before any setGlobalEncryptionManager call", () =>
        {
            expect(hasGlobalEncryptionManager()).toBe(false);
        });

        test("getGlobalEncryptionManager throws a descriptive error when called before bind — fail loud, not silently produce a wrong manager", () =>
        {
            let thrown: unknown = null;
            try { getGlobalEncryptionManager(); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(GlobalServiceNotBoundError);
            const message = (thrown as Error).message;
            // The message must mention the Lockbox-facade and the
            // boot ordering, otherwise the operator reading the
            // exception cannot diagnose it.
            expect(message).toContain("Lockbox");
            expect(message).toContain("Encryption module");
        });
    });

    describe("set / get lifecycle", () =>
    {
        test("setGlobalEncryptionManager publishes the manager so subsequent gets return that same instance (identity, not a copy)", () =>
        {
            const manager = makeEncryptionManager();
            setGlobalEncryptionManager(manager);

            const retrieved = getGlobalEncryptionManager();
            expect(retrieved).toBe(manager);
        });

        test("hasGlobalEncryptionManager flips to true after the first set", () =>
        {
            expect(hasGlobalEncryptionManager()).toBe(false);
            setGlobalEncryptionManager(makeEncryptionManager());
            expect(hasGlobalEncryptionManager()).toBe(true);
        });

        test("setGlobalEncryptionManager replaces the previously-bound manager — re-binding is observable on the next get", () =>
        {
            const first  = makeEncryptionManager();
            const second = makeEncryptionManager();
            setGlobalEncryptionManager(first);
            setGlobalEncryptionManager(second);

            expect(getGlobalEncryptionManager()).toBe(second);
            expect(getGlobalEncryptionManager()).not.toBe(first);
        });
    });

    describe("resetGlobalEncryptionManager", () =>
    {
        test("clears the bound manager — has returns false again after reset", () =>
        {
            setGlobalEncryptionManager(makeEncryptionManager());
            expect(hasGlobalEncryptionManager()).toBe(true);

            resetGlobalEncryptionManager();
            expect(hasGlobalEncryptionManager()).toBe(false);
        });

        test("after reset, get throws the same descriptive error as before any set", () =>
        {
            setGlobalEncryptionManager(makeEncryptionManager());
            resetGlobalEncryptionManager();

            expect(() => getGlobalEncryptionManager()).toThrow(GlobalServiceNotBoundError);
        });

        test("calling reset on an already-empty slot is idempotent (no throw)", () =>
        {
            // Defensive — tests sometimes call reset in afterEach
            // even when no manager was bound during the test.
            expect(() => resetGlobalEncryptionManager()).not.toThrow();
        });
    });

    describe("cross-import-path identity (the symbol-keyed slot property)", () =>
    {
        test("the slot is keyed by Symbol.for so duplicate physical imports share state", () =>
        {
            // The slot lives at `globalThis[Symbol.for("voltis.framework.GlobalEncryptionManagerAccessor.slot")]`.
            // Verifying the symbol-key approach: looking up the
            // global symbol independently and reading the bound
            // manager directly must return the same instance the
            // accessor returns.
            const manager = makeEncryptionManager();
            setGlobalEncryptionManager(manager);

            const slotKey = Symbol.for("voltis.framework.GlobalEncryptionManagerAccessor.slot");
            const globalRecord = globalThis as Record<PropertyKey, unknown>;
            const directSlot = globalRecord[slotKey] as { boundService: EncryptionManager } | undefined;

            expect(directSlot).toBeDefined();
            expect(directSlot!.boundService).toBe(manager);
        });
    });
});
