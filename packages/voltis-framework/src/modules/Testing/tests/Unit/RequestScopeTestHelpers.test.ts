import { describe, expect, test } from "bun:test";

import { RequestScopedInstanceStore } from "#voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { RequestScope } from "#voltis/modules/Container/RequestScope/RequestScope";
import { RequestScopeChannel } from "#voltis/modules/Container/RequestScope/RequestScopeFrame";
import type { ScopeOutcome } from "#voltis/modules/Container/Types/ScopeOutcome";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { TestJobContexts } from "#voltis/modules/Testing/Internal/Job/TestJobContexts";
import {
    runInEndingTestRequestScope,
    runInTestRequestScope,
    testRequestFrame,
} from "#voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";

/**
 * The request-scope helpers the suites open frames with: a TEST frame
 * around a callback, over the store a test passes or a fresh one, and a
 * scope that ends as a kernel ends a request, with the outcome the test
 * states.
 */

/** The outcomes `store` is disposed with, as its disposal listeners receive them. */
function outcomesOf(store: RequestScopedInstanceStore): ScopeOutcome[]
{
    const receivedOutcomes: ScopeOutcome[] = [];

    store.onDispose((outcome) => receivedOutcomes.push(outcome));

    return receivedOutcomes;
}

describe("runInTestRequestScope", () => {
    test("opens a TEST frame over the store it is given, with no parent, and leaves the store live", () => {
        const store = new RequestScopedInstanceStore();

        const frame = runInTestRequestScope(() => RequestScope.currentFrame(), { store });

        expect(frame?.channel).toBe(RequestScopeChannel.TEST);
        expect(frame?.requestScopedInstanceStore).toBe(store);
        expect(frame?.parentFrame).toBeNull();
        expect(store.isDisposed).toBe(false);
    });

    test("opens the channel a test names, with the context it gives, for code that narrows on the frame's channel", () => {
        const jobContext = TestJobContexts.of();

        const frame = runInTestRequestScope(() => RequestScope.currentFrame(), {
            channel: RequestScopeChannel.JOB,
            channelContext: jobContext,
        });

        expect(frame?.channel).toBe(RequestScopeChannel.JOB);
        expect(frame?.channelContext).toBe(jobContext);
    });
});

describe("testRequestFrame", () => {
    test("builds the frame runInTestRequestScope() opens, TEST over a fresh store with no parent, without opening it", () => {
        const frame = testRequestFrame();

        expect(frame.channel).toBe(RequestScopeChannel.TEST);
        expect(frame.requestScopedInstanceStore).toBeInstanceOf(RequestScopedInstanceStore);
        expect(frame.parentFrame).toBeNull();
        expect(RequestScope.currentFrame()).toBeNull();
    });

    test("takes the channel, context and parent a test names, so a frame can be opened as part of another's request", () => {
        const parent = testRequestFrame({ channel: RequestScopeChannel.JOB, channelContext: TestJobContexts.of() });
        const child = testRequestFrame({ channel: RequestScopeChannel.CONSOLE, parentFrame: parent });

        expect(child.parentFrame).toBe(parent);
        expect(RequestScope.run(child, () => RequestScope.outermostLiveFrame())).toBe(parent);
        expect(testRequestFrame().requestScopedInstanceStore).not.toBe(testRequestFrame().requestScopedInstanceStore);
    });
});

describe("runInEndingTestRequestScope", () => {
    test("runs work in a TEST frame over a store of its own, hands work that store, and returns what work returned", async () => {
        const stores: { inFrame: RequestScopedInstanceStore | null; handedOver: RequestScopedInstanceStore | null } = { inFrame: null, handedOver: null };

        const result = await runInEndingTestRequestScope((store) =>
        {
            stores.inFrame = RequestScope.requireFrame().requestScopedInstanceStore;
            stores.handedOver = store;

            return 42;
        });

        expect(result).toBe(42);
        expect(stores.handedOver).not.toBeNull();
        expect(stores.handedOver).toBe(stores.inFrame);
    });

    test("ends the scope completed when no outcome is stated, after work has settled", async () => {
        const recorded: { outcomes: ScopeOutcome[] | null; disposedDuringWork: boolean | null } = { outcomes: null, disposedDuringWork: null };

        await runInEndingTestRequestScope(async (store) =>
        {
            recorded.outcomes = outcomesOf(store);
            await Promise.resolve();
            recorded.disposedDuringWork = store.isDisposed;
        });

        expect(recorded.disposedDuringWork).toBe(false);
        expect(recorded.outcomes).toEqual([{ outcome: "completed" }]);
    });

    test.each([
        [{ outcome: "failed", reason: "threw" }],
        [{ outcome: "failed", reason: "disconnected" }],
        [{ outcome: "failed", reason: "shutdown" }],
    ] as const)("ends the scope with the outcome stated, %j", async (statedOutcome) => {
        let outcomes: ScopeOutcome[] = [];

        await runInEndingTestRequestScope((store) =>
        {
            outcomes = outcomesOf(store);
        }, statedOutcome);

        expect(outcomes).toEqual([statedOutcome]);
    });

    test("ends the scope with the stated outcome when work throws, then lets the throw through", async () => {
        const failure = new Error("the handler failed");
        let outcomes: ScopeOutcome[] = [];

        const thrown = await FailureCapture.rejection(() => runInEndingTestRequestScope((store) =>
        {
            outcomes = outcomesOf(store);

            throw failure;
        }, { outcome: "failed", reason: "threw" }), Error);

        expect(thrown).toBe(failure);
        expect(outcomes).toEqual([{ outcome: "failed", reason: "threw" }]);
    });

    test("names the frame's parent when given one, as an in-process command's frame names its caller's", async () => {
        const callerFrame = runInTestRequestScope(() => RequestScope.requireFrame());

        const parent = await runInEndingTestRequestScope(() => RequestScope.requireFrame().parentFrame, { outcome: "completed" }, { parentFrame: callerFrame });

        expect(parent).toBe(callerFrame);
    });
});
