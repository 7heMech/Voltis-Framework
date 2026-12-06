import { describe, expect, test } from "bun:test";

import { AbortSignalWaiter } from "@voltis/modules/Testing/Internal/Async/AbortSignalWaiter";

/**
 * `AbortSignalWaiter` is what a fixture's stream producer waits on to
 * stay open until its stream ends. The suites that hold streams open
 * rely on two things: the wait does not end before the signal is
 * aborted, and a signal aborted before the wait began ends it at once,
 * since its abort event will never fire again.
 */

/** Lets every callback already queued run, a turn of the event loop, so a wait that was going to end has ended. */
function untilQueuedCallbacksHaveRun(): Promise<void>
{
    return new Promise((resolve) =>
    {
        setImmediate(resolve);
    });
}

describe("AbortSignalWaiter", () =>
{
    test("untilAborted() waits while the signal is not aborted, and resolves once it is", async () =>
    {
        const controller = new AbortController();
        const steps: string[] = [];
        const waiting = AbortSignalWaiter.untilAborted(controller.signal).then(() =>
        {
            steps.push("resolved");
        });

        await untilQueuedCallbacksHaveRun();
        steps.push("aborting");
        controller.abort(new Error("the stream ended"));
        await waiting;

        expect(steps).toEqual(["aborting", "resolved"]);
    });

    test("untilAborted() resolves at once for a signal aborted before the wait began", async () =>
    {
        const steps: string[] = [];
        const waiting = AbortSignalWaiter.untilAborted(AbortSignal.abort()).then(() =>
        {
            steps.push("resolved");
        });

        await untilQueuedCallbacksHaveRun();
        steps.push("a turn later");
        await waiting;

        expect(steps).toEqual(["resolved", "a turn later"]);
    });
});
