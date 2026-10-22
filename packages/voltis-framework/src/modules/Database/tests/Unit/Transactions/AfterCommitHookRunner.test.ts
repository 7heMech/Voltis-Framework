import { afterEach, describe, expect, test } from "bun:test";

import { AfterCommitHookError } from "@voltis/modules/Database/Errors/AfterCommitHookError";
import { AfterCommitHookRunner } from "@voltis/modules/Database/Transactions/AfterCommitHookRunner";
import { AfterCommitHookFailureMode } from "@voltis/modules/Database/Types/AfterCommitHookFailureMode";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { TransactionHook } from "@voltis/modules/Database/Types/TransactionHook";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * The one rule set for the hooks a transaction runs after its COMMIT and
 * for the unit of work's callbacks run outside a transaction: one at a
 * time, in the order queued, each awaited; a failure logged with the
 * rest still run (`log`), or the run stopped with `AfterCommitHookError`
 * (`throw`). A run with no connection is the unit of work's callbacks
 * after a commit that had nothing to write, and both its log line and
 * its error say so.
 */

const loggerRestorers: (() => void)[] = [];

function captureLogs(): CapturingTransport
{
    const { transport, restore } = installCapturingLogger();

    loggerRestorers.push(restore);

    return transport;
}

/** The error-level records logged so far, by message and context. */
async function loggedErrors(transport: CapturingTransport): Promise<readonly { readonly message: string; readonly context: unknown }[]>
{
    await log().flush();

    return transport.records()
        .filter((record) => record.level === LogLevel.ERROR)
        .map((record) => ({ message: record.message, context: record.context }));
}

/** A hook that records its run under `name`, after waiting a tick, so a run that did not await it would show. */
function recordingHook(runs: string[], name: string): TransactionHook
{
    return async () =>
    {
        runs.push(`${name} started`);
        await Promise.resolve();
        runs.push(`${name} finished`);
    };
}

afterEach(() =>
{
    for (const restore of loggerRestorers.splice(0))
    {
        restore();
    }
});

describe("AfterCommitHookRunner.run()", () => {
    test("runs the hooks one at a time, in the order they were queued, each awaited before the next starts", async () => {
        const runs: string[] = [];

        await AfterCommitHookRunner.run([recordingHook(runs, "first"), recordingHook(runs, "second")], AfterCommitHookFailureMode.Log, "primary");

        expect(runs).toEqual(["first started", "first finished", "second started", "second finished"]);
    });

    describe("under the log mode", () => {
        test("a failing hook is logged by its position and connection, and the hooks after it still run", async () => {
            const transport = captureLogs();
            const runs: string[] = [];

            await AfterCommitHookRunner.run([
                recordingHook(runs, "first"),
                () =>
                {
                    throw new Error("the second hook's own failure");
                },
                recordingHook(runs, "third"),
            ], AfterCommitHookFailureMode.Log, "primary");

            expect(runs).toEqual(["first started", "first finished", "third started", "third finished"]);
            expect(await loggedErrors(transport)).toEqual([{
                message: "An afterCommit hook (position 2) on 'primary' failed — the commit stood; remaining hooks continue (afterCommitHookFailure: \"log\").",
                context: { connection: "primary", hookPosition: 2, error: "the second hook's own failure" },
            }]);
        });

        test("with no connection, the log says the commit had nothing to write", async () => {
            const transport = captureLogs();

            await AfterCommitHookRunner.run([() =>
            {
                throw new Error("the callback's own failure");
            }], AfterCommitHookFailureMode.Log, null);

            expect(await loggedErrors(transport)).toEqual([{
                message: "An afterCommit callback (position 1) failed after a commit() that had nothing to write; remaining callbacks continue (afterCommitHookFailure: \"log\").",
                context: { hookPosition: 1, error: "the callback's own failure" },
            }]);
        });

        test("a hook that throws something other than an Error is logged by its text, and a rejected promise as a throw", async () => {
            const transport = captureLogs();

            await AfterCommitHookRunner.run([
                () =>
                {
                    throw "a thrown string";
                },
                async () =>
                {
                    await Promise.reject(new Error("a rejection"));
                },
            ], AfterCommitHookFailureMode.Log, "primary");

            expect((await loggedErrors(transport)).map((logged) => logged.context)).toEqual([
                { connection: "primary", hookPosition: 1, error: "a thrown string" },
                { connection: "primary", hookPosition: 2, error: "a rejection" },
            ]);
        });
    });

    describe("under the throw mode", () => {
        test("the first failure stops the run with AfterCommitHookError, carrying its connection, its position and the failure as its cause", async () => {
            const runs: string[] = [];
            const hookFailure = new Error("the second hook's own failure");

            const refusal = await FailureCapture.rejection(async () => await AfterCommitHookRunner.run([
                recordingHook(runs, "first"),
                () =>
                {
                    throw hookFailure;
                },
                recordingHook(runs, "third"),
            ], AfterCommitHookFailureMode.Throw, "primary"), AfterCommitHookError);

            expect(runs).toEqual(["first started", "first finished"]);
            expect([refusal.connectionName, refusal.hookPosition, refusal.cause]).toEqual(["primary", 2, hookFailure]);
            expect(refusal.message).toContain("An afterCommit hook (position 2) on connection 'primary' failed (failure attached as cause).");
            expect(refusal.message).toContain("The transaction had already COMMITTED, so the database changes are durable");
        });

        test("with no connection, the error says the commit had nothing to write, so no data was at stake", async () => {
            const refusal = await FailureCapture.rejection(async () => await AfterCommitHookRunner.run([() =>
            {
                throw new Error("the callback's own failure");
            }], AfterCommitHookFailureMode.Throw, null), AfterCommitHookError);

            expect([refusal.connectionName, refusal.hookPosition]).toEqual([null, 1]);
            expect(refusal.message).toContain("An afterCommit callback (position 1) failed (failure attached as cause). It ran after a commit() that had nothing to write, so no data was at stake.");
        });

        test("a run whose hooks all succeed throws nothing", async () => {
            const runs: string[] = [];

            await AfterCommitHookRunner.run([recordingHook(runs, "only")], AfterCommitHookFailureMode.Throw, "primary");

            expect(runs).toEqual(["only started", "only finished"]);
        });
    });
});
