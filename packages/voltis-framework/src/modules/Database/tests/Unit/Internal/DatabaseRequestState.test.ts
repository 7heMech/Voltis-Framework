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

    test("instances are isolated — one invocation's flags never appear on another's state", () => {
        const firstInvocationState = new DatabaseRequestState();
        const secondInvocationState = new DatabaseRequestState();

        firstInvocationState.flagStickyWrite("primary");

        expect(secondInvocationState.hasStickyWrite("primary")).toBe(false);
    });
});
