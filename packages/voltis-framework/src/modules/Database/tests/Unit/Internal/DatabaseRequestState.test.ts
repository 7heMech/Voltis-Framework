import { describe, expect, test } from "bun:test";

import { DatabaseRequestState } from "@voltis/modules/Database/Internal/DatabaseRequestState";

describe("DatabaseRequestState", () => {
    test("a connection is unflagged until its first sticky write", () => {
        const requestState = new DatabaseRequestState();

        expect(requestState.hasStickyWrite("primary")).toBe(false);
    });

    test("flagging records exactly the named connection — others stay unflagged", () => {
        const requestState = new DatabaseRequestState();

        requestState.flagStickyWrite("primary");

        expect(requestState.hasStickyWrite("primary")).toBe(true);
        expect(requestState.hasStickyWrite("reports")).toBe(false);
    });

    test("re-flagging the same connection is idempotent", () => {
        const requestState = new DatabaseRequestState();

        requestState.flagStickyWrite("primary");
        requestState.flagStickyWrite("primary");

        expect(requestState.hasStickyWrite("primary")).toBe(true);
    });

    // Cross-FRAME isolation — the property that actually protects one
    // request from another — is proven where the frames exist:
    // ReadWriteRouter.test.ts opens real request scopes, sequential and
    // interleaved, and pins that one invocation's flags never reach
    // another's. This case guards only the narrower structural claim
    // beneath it: the flag store is per-instance, not class-level state.
    test("the flag store is per-instance — a second state object shares nothing with the first", () => {
        const firstInvocationState = new DatabaseRequestState();
        const secondInvocationState = new DatabaseRequestState();

        firstInvocationState.flagStickyWrite("primary");

        expect(firstInvocationState.hasStickyWrite("primary")).toBe(true);
        expect(secondInvocationState.hasStickyWrite("primary")).toBe(false);
    });

    describe("connection names are opaque keys, matched exactly", () => {
        // A Set keys on the string itself. A plain-object store would
        // answer these off the prototype chain — `"constructor" in {}`
        // is true — silently pinning unrelated connections to the write
        // side, so the shape is worth holding.
        const INHERITED_PROPERTY_NAMES = ["__proto__", "constructor", "hasOwnProperty", "toString", "valueOf"];

        test("an empty state reports no sticky write for any inherited property name", () => {
            const requestState = new DatabaseRequestState();

            for (const inheritedName of INHERITED_PROPERTY_NAMES)
            {
                expect(requestState.hasStickyWrite(inheritedName)).toBe(false);
            }
        });

        test("a prototype-shaped name flags only itself — its siblings stay unflagged", () => {
            const requestState = new DatabaseRequestState();

            requestState.flagStickyWrite("__proto__");

            expect(requestState.hasStickyWrite("__proto__")).toBe(true);
            expect(requestState.hasStickyWrite("constructor")).toBe(false);
            expect(requestState.hasStickyWrite("primary")).toBe(false);
        });

        test("names match exactly — case, surrounding whitespace and the empty string are all distinct connections", () => {
            const requestState = new DatabaseRequestState();

            requestState.flagStickyWrite("primary");

            expect(requestState.hasStickyWrite("Primary")).toBe(false);
            expect(requestState.hasStickyWrite("primary ")).toBe(false);
            expect(requestState.hasStickyWrite("")).toBe(false);
        });
    });
});
