import { afterEach, describe, expect, spyOn, test } from "bun:test";

import { DatabaseRequestState } from "#voltis/modules/Database/Internal/DatabaseRequestState";
import { RequestScopedInstanceStore } from "#voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import {
    CapturingTransport,
    installCapturingLogger,
} from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { log } from "#voltis/modules/Logging/Helpers/log";
import type { OpenStream } from "#voltis/modules/Database/Query/Execution/Types/OpenStream";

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

/** The structural `OpenStream` slice the stream half of the net holds. */
type StubOpenStream = OpenStream & { closeCallCount: number };

function stubOpenStream(options: {
    readonly connectionName?: string;
    readonly isOpen?: boolean;
    readonly closeFailure?: Error;
} = {}): StubOpenStream
{
    const stubStream: StubOpenStream = {
        connectionName: options.connectionName ?? "primary",
        isOpen: options.isOpen ?? true,
        // The description is all the net has: a text with placeholders
        // and a count, which is exactly what the warning may carry.
        statementDescription: { sql: "select id from users where team_id = $1", parameterCount: 1 },
        closeCallCount: 0,
        close: async (): Promise<void> =>
        {
            stubStream.closeCallCount += 1;

            if (options.closeFailure !== undefined)
            {
                throw options.closeFailure;
            }
        },
        dropFetchedRows: (): void => undefined,
    };

    return stubStream;
}

/**
 * Makes the Database channel's warning throw for a message that holds
 * `fragment`, as a logger in a bad state during teardown can, and records
 * every line written to stderr meanwhile, writing none of them. Both are
 * put back by `restore()`.
 */
function failWarningsHolding(fragment: string): { readonly stderrLines: string[]; readonly restore: () => void }
{
    const channel = log().channel("Database");
    const realWarn = channel.warn.bind(channel);
    const stderrLines: string[] = [];
    const warnSpy = spyOn(channel, "warn").mockImplementation((message: string, context?: Readonly<Record<string, unknown>>): void =>
    {
        if (message.includes(fragment))
        {
            throw new Error("the logger could not write the warning");
        }

        realWarn(message, context);
    });
    const stderrSpy = spyOn(process.stderr, "write").mockImplementation(((line: string | Uint8Array): boolean =>
    {
        stderrLines.push(String(line));

        return true;
    }) as never);

    return {
        stderrLines: stderrLines,
        restore: (): void =>
        {
            warnSpy.mockRestore();
            stderrSpy.mockRestore();
        },
    };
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
            store.dispose({ outcome: "completed" });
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
            store.dispose({ outcome: "completed" });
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
            store.dispose({ outcome: "completed" });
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
            store.dispose({ outcome: "completed" });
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
                get: function(): boolean
                {
                    throw new Error("this handle's state accessor is broken");
                },
            });
            const healthyLeak = stubOpenTransaction({ connectionName: "analytics" });

            requestState.registerOpenManualTransaction(brokenLeak, store);
            requestState.registerOpenManualTransaction(healthyLeak, store);

            expect(() => store.dispose({ outcome: "completed" })).not.toThrow();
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
            expect(() => store.dispose({ outcome: "completed" })).not.toThrow();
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

            expect(() => store.dispose({ outcome: "completed" })).not.toThrow();

            // The rollback is fire-and-forget; its catch needs a turn of
            // the loop before the failure warning exists to read.
            await new Promise((resolve) => setTimeout(resolve, 10));
            await log().flush();

            const sweepWarnings = databaseWarnings(capturedLogs);
            expect(sweepWarnings.some((message) => message.includes("still open when its request settled"))).toBe(true);
            expect(sweepWarnings.some((message) => message.includes("failed"))).toBe(true);
        });

        test("when the logger fails while reporting a failed rollback, one line on stderr says so, and nothing is handed to the runtime as an uncaught failure", async () => {
            captureLogs();

            const requestState = new DatabaseRequestState();
            const store = new RequestScopedInstanceStore();
            const failing = failWarningsHolding("Rolling back the leaked manual transaction");
            const realReportError = globalThis.reportError;
            const reportedToRuntime: unknown[] = [];

            globalThis.reportError = (failure: unknown): void =>
            {
                reportedToRuntime.push(failure);
            };

            try
            {
                requestState.registerOpenManualTransaction(
                    stubOpenTransaction({ connectionName: "primary", rollbackFailure: new Error("the connection is already gone") }),
                    store
                );
                store.dispose({ outcome: "completed" });
                await new Promise((resolve) => setTimeout(resolve, 10));

                expect(failing.stderrLines).toEqual([
                    "The logger failed while a leaked manual transaction's failed rollback was being reported: " +
                    "Error: the logger could not write the warning\n",
                ]);
                expect(reportedToRuntime).toEqual([]);
            }
            finally
            {
                globalThis.reportError = realReportError;
                failing.restore();
            }
        });
    });

    describe("hasOpenManualTransactionOn — the handle the unit of work refuses to commit beside", () => {
        test("an open handle on the connection counts, and one on another connection does not", () => {
            const requestState = new DatabaseRequestState();

            requestState.registerOpenManualTransaction(stubOpenTransaction({ connectionName: "primary" }), new RequestScopedInstanceStore());

            expect(requestState.hasOpenManualTransactionOn("primary")).toBe(true);
            expect(requestState.hasOpenManualTransactionOn("analytics")).toBe(false);
        });

        test("a handle whose commit() or rollback() is still running no longer counts, though its registration is not yet cleared", () => {
            const requestState = new DatabaseRequestState();
            const settlingTransaction = stubOpenTransaction({ connectionName: "primary" });

            requestState.registerOpenManualTransaction(settlingTransaction, new RequestScopedInstanceStore());

            // A handle reads as settled from the moment commit() or
            // rollback() is called; its registration is cleared only when
            // that call finishes, after the COMMIT or ROLLBACK round trip.
            settlingTransaction.isSettled = true;

            expect(requestState.hasOpenManualTransactionOn("primary")).toBe(false);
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

    describe("the open-stream registry — the same net for the other object that holds a connection", () => {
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

        test("a stream still open at store disposal is closed once, with ONE warning carrying its age, its text and its parameter count", async () => {
            const capturedLogs = captureLogs();
            const requestState = new DatabaseRequestState();
            const store = new RequestScopedInstanceStore();
            const leakedStream = stubOpenStream({ connectionName: "primary" });

            requestState.registerOpenStream(leakedStream, store);
            store.dispose({ outcome: "completed" });
            await log().flush();

            expect(leakedStream.closeCallCount).toBe(1);

            const leakWarnings = capturedLogs.records().filter((record) => record.message.startsWith("A stream on"));

            expect(leakWarnings).toHaveLength(1);
            expect(leakWarnings[0]?.levelName).toBe("WARN");
            expect(leakWarnings[0]?.context).toMatchObject({
                connection: "primary",
                sql: "select id from users where team_id = $1",
                parameterCount: 1,
            });
            expect(typeof leakWarnings[0]?.context["openForMs"]).toBe("number");
        });

        test("a stream that already ended is skipped — nothing is closed and nothing is warned about", async () => {
            const capturedLogs = captureLogs();
            const requestState = new DatabaseRequestState();
            const store = new RequestScopedInstanceStore();
            const finishedStream = stubOpenStream({ isOpen: false });

            requestState.registerOpenStream(finishedStream, store);
            store.dispose({ outcome: "completed" });
            await log().flush();

            expect(finishedStream.closeCallCount).toBe(0);
            expect(databaseWarnings(capturedLogs)).toEqual([]);
        });

        test("a stream cleared before disposal is out of the net entirely", async () => {
            const capturedLogs = captureLogs();
            const requestState = new DatabaseRequestState();
            const store = new RequestScopedInstanceStore();
            const stream = stubOpenStream();

            requestState.registerOpenStream(stream, store);
            requestState.clearClosedStream(stream);
            store.dispose({ outcome: "completed" });
            await log().flush();

            expect(stream.closeCallCount).toBe(0);
            expect(databaseWarnings(capturedLogs)).toEqual([]);
        });

        test("a close that fails is reported and the sweep carries on to the next stream", async () => {
            const capturedLogs = captureLogs();
            const requestState = new DatabaseRequestState();
            const store = new RequestScopedInstanceStore();
            const failingStream = stubOpenStream({
                connectionName: "primary",
                closeFailure: new Error("the connection is already gone"),
            });
            const laterStream = stubOpenStream({ connectionName: "reports" });

            requestState.registerOpenStream(failingStream, store);
            requestState.registerOpenStream(laterStream, store);
            store.dispose({ outcome: "completed" });
            await log().flush();

            expect(laterStream.closeCallCount).toBe(1);
            expect(capturedLogs.records().some(
                (record) => record.message.includes("Closing the leaked stream on 'primary' failed")
            )).toBe(true);
        });

        test("when the logger fails while reporting a failed close, one line on stderr says so, and the sweep still reaches the next stream", async () => {
            captureLogs();

            const requestState = new DatabaseRequestState();
            const store = new RequestScopedInstanceStore();
            const failing = failWarningsHolding("Closing the leaked stream");
            const laterStream = stubOpenStream({ connectionName: "reports" });

            try
            {
                requestState.registerOpenStream(stubOpenStream({ connectionName: "primary", closeFailure: new Error("gone") }), store);
                requestState.registerOpenStream(laterStream, store);
                store.dispose({ outcome: "completed" });
                await new Promise((resolve) => setTimeout(resolve, 10));

                expect(laterStream.closeCallCount).toBe(1);
                expect(failing.stderrLines).toEqual([
                    "The logger failed while a leaked stream's failed close was being reported: " +
                    "Error: the logger could not write the warning\n",
                ]);
            }
            finally
            {
                failing.restore();
            }
        });

        test("one disposal listener serves both registries — a single dispose sweeps each exactly once", async () => {
            const capturedLogs = captureLogs();
            const requestState = new DatabaseRequestState();
            const store = new RequestScopedInstanceStore();
            const leakedStream = stubOpenStream();
            const leakedTransaction = stubOpenTransaction();

            requestState.registerOpenStream(leakedStream, store);
            requestState.registerOpenManualTransaction(leakedTransaction, store);
            store.dispose({ outcome: "completed" });
            store.dispose({ outcome: "completed" });
            await log().flush();

            expect(leakedStream.closeCallCount).toBe(1);
            expect(leakedTransaction.rollbackCallCount).toBe(1);
            expect(databaseWarnings(capturedLogs)).toHaveLength(2);
        });
    });
});
