import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import {
    getGlobalHashManager,
    hasGlobalHashManager,
    resetGlobalHashManager,
    setGlobalHashManager,
} from "@voltis/modules/Hashing/Internal/GlobalHashManagerAccessor";
import type { HashManager } from "@voltis/modules/Hashing/HashManager";

// A bare stub — the accessor only stores and returns the reference,
// so we don't need a real HashManager here.
const stubManager = { _tag: "stub" } as unknown as HashManager;

describe("GlobalHashManagerAccessor", () => {
    // Reset both before AND after each test. The slot lives on
    // globalThis under a stable Symbol key, so any prior test file
    // (e.g. HashingFrameworkModuleBoot integration) that bound a
    // manager can leak into the first test here under Bun's
    // shared-process test execution. Belt + braces guarantees a
    // clean slot at the start of every assertion.
    beforeEach(() =>
    {
        resetGlobalHashManager();
    });
    afterEach(() =>
    {
        resetGlobalHashManager();
    });

    describe("hasGlobalHashManager", () => {
        test("returns false when no manager has been bound", () => {
            // The accessor must distinguish "not bound yet" from
            // "bound to a falsy value" — used by callers that need
            // to no-op when the module hasn't booted yet.
            expect(hasGlobalHashManager()).toBe(false);
        });

        test("returns true once setGlobalHashManager has been called", () => {
            setGlobalHashManager(stubManager);
            expect(hasGlobalHashManager()).toBe(true);
        });
    });

    describe("getGlobalHashManager", () => {
        test("returns the exact manager that was bound (identity, not a copy)", () => {
            setGlobalHashManager(stubManager);
            expect(getGlobalHashManager()).toBe(stubManager);
        });

        test("throws a clear, actionable Error when read before any bind", () => {
            // This is the eager-failure contract: rather than returning
            // a partly-initialised manager, the accessor fails loud
            // with a message pointing at the missing config.
            expect(() => getGlobalHashManager()).toThrow(/before the Hashing module finished its boot/);
        });
    });

    describe("setGlobalHashManager — re-bind semantics", () => {
        test("replaces an already-bound manager (so Hash.bind in tests works)", () => {
            const firstManager = { _tag: "first" } as unknown as HashManager;
            const secondManager = { _tag: "second" } as unknown as HashManager;
            setGlobalHashManager(firstManager);
            setGlobalHashManager(secondManager);
            expect(getGlobalHashManager()).toBe(secondManager);
        });
    });

    describe("resetGlobalHashManager", () => {
        test("returns the accessor to the unbound state so subsequent reads fail loud", () => {
            setGlobalHashManager(stubManager);
            resetGlobalHashManager();
            expect(hasGlobalHashManager()).toBe(false);
            expect(() => getGlobalHashManager()).toThrow();
        });
    });
});
