import { afterEach, describe, expect, test } from "bun:test";

import { DatabaseRequestState } from "@voltis/modules/Database/Internal/DatabaseRequestState";
import { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import {
    CapturingTransport,
    installCapturingLogger,
} from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { log } from "@voltis/modules/Logging/Helpers/log";

/**
 * A stub satisfying the structural `OpenManualTransaction` slice the
 * leak net holds — just enough to observe the sweep's decisions.
 */
type StubManualTransaction = {
    readonly connectionName: string;
    isSettled: boolean;
    rollbackCallCount: number;
    rollback(): Promise<void>;
};

function stubOpenTransaction(options: {
    readonly connectionName?: string;
    readonly isSettled?: boolean;
    readonly rollbackFailure?: Error;
} = {}): StubManualTransaction
{
    const stubTransaction: StubManualTransaction = {
        connectionName: options.connectionName ?? "primary",
        isSettled: options.isSettled ?? false,
        rollbackCallCount: 0,
        rollback: async (): Promise<void> =>
        {
            stubTransaction.rollbackCallCount += 1;

            if (options.rollbackFailure !== undefined)
            {
                throw options.rollbackFailure;
            }
        },
    };

    return stubTransaction;
}

function databaseWarnings(capturedLogs: CapturingTransport): readonly string[]
{
    return capturedLogs.records()
        .filter((record) => record.channel === "Database" && record.levelName === "WARN")
        .map((record) => record.message);
}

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

    describe("the open-manual-transaction registry — the request-settlement leak net", () => {
        let restoreLogger: (() => void) | null = null;

        afterEach(() =>
        {
            restoreLogger?.();
            restoreLogger = null;
        });

        function captureLogs(): CapturingTransport
        {
            const installed = installCapturingLogger();
            restoreLogger = installed.restore;

            return installed.transport;
        }

        test("a handle still open at store disposal is rolled back exactly once, with ONE warning naming the connection and its open-for age", async () => {
            const capturedLogs = captureLogs();
            const requestState = new DatabaseRequestState();
            const store = new RequestScopedInstanceStore();
            const leakedTransaction = stubOpenTransaction({ connectionName: "primary" });

            requestState.registerOpenManualTransaction(leakedTransaction, store);
            store.dispose();
            await log().flush();

            expect(leakedTransaction.rollbackCallCount).toBe(1);

            const leakWarnings = capturedLogs.records().filter(
                (record) => record.message.includes("still open when its request settled")
            );
            expect(leakWarnings).toHaveLength(1);
            expect(leakWarnings[0]?.levelName).toBe("WARN");
            expect(leakWarnings[0]?.context["connection"]).toBe("primary");
            expect(typeof leakWarnings[0]?.context["openForMs"]).toBe("number");
        });

        test("a handle that settled before disposal is skipped — no rollback, no warning", async () => {
            const capturedLogs = captureLogs();
            const requestState = new DatabaseRequestState();
            const store = new RequestScopedInstanceStore();
            const settledTransaction = stubOpenTransaction({ isSettled: true });

            requestState.registerOpenManualTransaction(settledTransaction, store);
            store.dispose();
            await log().flush();

            expect(settledTransaction.rollbackCallCount).toBe(0);
            expect(databaseWarnings(capturedLogs)).toHaveLength(0);
        });

        test("clearSettledManualTransaction removes the handle — disposal then touches nothing", async () => {
            const capturedLogs = captureLogs();
            const requestState = new DatabaseRequestState();
            const store = new RequestScopedInstanceStore();
            const settledTransaction = stubOpenTransaction();

            requestState.registerOpenManualTransaction(settledTransaction, store);
            requestState.clearSettledManualTransaction(settledTransaction);
            store.dispose();
            await log().flush();

            expect(settledTransaction.rollbackCallCount).toBe(0);
            expect(databaseWarnings(capturedLogs)).toHaveLength(0);
        });

        test("every still-open handle is swept, each with its own warning", async () => {
            const capturedLogs = captureLogs();
            const requestState = new DatabaseRequestState();
            const store = new RequestScopedInstanceStore();
            const firstLeak = stubOpenTransaction({ connectionName: "primary" });
            const secondLeak = stubOpenTransaction({ connectionName: "analytics" });

            requestState.registerOpenManualTransaction(firstLeak, store);
            requestState.registerOpenManualTransaction(secondLeak, store);
            store.dispose();
            await log().flush();

            expect(firstLeak.rollbackCallCount).toBe(1);
            expect(secondLeak.rollbackCallCount).toBe(1);

            const leakWarnings = capturedLogs.records().filter(
                (record) => record.message.includes("still open when its request settled")
            );
            expect(leakWarnings.map((record) => record.context["connection"])).toEqual(["primary", "analytics"]);
        });

        test("one broken handle cannot strand the rest — the sweep isolates each handle and still clears the registry", async () => {
            // Regression: the sweep loop had no per-handle isolation, so
            // a synchronous throw while processing handle 1 (a throwing
            // property, a logger in a bad state) exited before handles
            // 2..N were examined — every remaining leaked connection
            // stayed checked out.
            const capturedLogs = captureLogs();
            const requestState = new DatabaseRequestState();
            const store = new RequestScopedInstanceStore();

            const brokenLeak = stubOpenTransaction({ connectionName: "primary" });
            Object.defineProperty(brokenLeak, "isSettled", {
                get(): boolean
                {
                    throw new Error("this handle's state accessor is broken");
                },
            });
            const healthyLeak = stubOpenTransaction({ connectionName: "analytics" });

            requestState.registerOpenManualTransaction(brokenLeak, store);
            requestState.registerOpenManualTransaction(healthyLeak, store);

            expect(() => store.dispose()).not.toThrow();
            await log().flush();

            // The healthy handle behind the broken one was still swept…
            expect(healthyLeak.rollbackCallCount).toBe(1);

            // …the broken one's failure was reported rather than
            // swallowed or rethrown…
            const sweepFailureWarnings = capturedLogs.records().filter(
                (record) => record.message.includes("Rolling back the leaked manual transaction on 'primary' failed")
            );
            expect(sweepFailureWarnings).toHaveLength(1);

            // …and the registry emptied regardless: a second disposal
            // sweep has nothing left to trip over.
            expect(() => store.dispose()).not.toThrow();
        });

        test("a rollback that itself fails is caught and logged — never an unhandled rejection masking the sweep", async () => {
            const capturedLogs = captureLogs();
            const requestState = new DatabaseRequestState();
            const store = new RequestScopedInstanceStore();
            const stubbornLeak = stubOpenTransaction({
                connectionName: "primary",
                rollbackFailure: new Error("the connection is already gone"),
            });

            requestState.registerOpenManualTransaction(stubbornLeak, store);

            expect(() => store.dispose()).not.toThrow();

            // The rollback is fire-and-forget; its catch needs a turn of
            // the loop before the failure warning exists to read.
            await new Promise((resolve) => setTimeout(resolve, 10));
            await log().flush();

            const sweepWarnings = databaseWarnings(capturedLogs);
            expect(sweepWarnings.some((message) => message.includes("still open when its request settled"))).toBe(true);
            expect(sweepWarnings.some((message) => message.includes("failed"))).toBe(true);
        });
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
