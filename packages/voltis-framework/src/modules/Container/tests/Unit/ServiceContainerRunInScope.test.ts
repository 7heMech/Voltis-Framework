import { describe, expect, test } from "bun:test";

import { ContainerDisposedError } from "@voltis/modules/Container/ContainerDisposedError";
import { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import { RequestScopeChannel } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import type { RequestScopeFrame } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import type { ScopeOutcome } from "@voltis/modules/Container/Types/ScopeOutcome";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";

/**
 * `container.runInScope(work)`: out-of-band work — a script, a scheduled
 * task, a warm-up — run in a request scope of its own, which ends with
 * the work's outcome. Ending it is what runs a scope's request-end work
 * (the unit of work's report, the database's leak net), so a store that
 * stayed open would drop that work silently. The scope is independent
 * of any request it is called from, and `work` gets the store to
 * resolve request-scoped services through.
 */

class VisitCounter
{
    public readonly counterTag: symbol = Symbol("visit-counter");
}

class OutOfBandFailure extends Error
{
    public constructor()
    {
        super("The out-of-band work failed.");
        this.name = "OutOfBandFailure";
    }
}

/** What `work` throws, failing the test when it throws nothing. */
async function rejectionOf(work: () => Promise<unknown>): Promise<unknown>
{
    try
    {
        await work();
    }
    catch (rejection)
    {
        return rejection;
    }

    throw new Error("Expected the work to throw, but it returned.");
}

/** What `work` saw of its scope, and the outcome its store was disposed with. */
type ObservedScope = {
    readonly frame: RequestScopeFrame | null;
    readonly chainLength: number;
    readonly storeHandedToWork: RequestScopedInstanceStore;
    readonly disposalOutcomes: ScopeOutcome[];
};

function observeScope(storeHandedToWork: RequestScopedInstanceStore): ObservedScope
{
    const disposalOutcomes: ScopeOutcome[] = [];

    storeHandedToWork.onDispose((outcome) =>
    {
        disposalOutcomes.push(outcome);
    });

    return {
        frame: RequestScope.currentFrame(),
        chainLength: RequestScope.liveFrameChain().length,
        storeHandedToWork: storeHandedToWork,
        disposalOutcomes: disposalOutcomes,
    };
}

describe("ServiceContainer.runInScope()", () => {
    test("work runs in an out-of-band frame of its own, over the store it is handed, and the result passes through", async () => {
        const container = createTestServiceContainer();

        const [result, observed] = await container.runInScope(async (store) =>
        {
            const observation = observeScope(store);
            await Promise.resolve();

            return ["warmed", observation] as const;
        });

        expect(result).toBe("warmed");
        expect(observed.frame?.channel).toBe(RequestScopeChannel.OUT_OF_BAND);
        expect(observed.frame?.requestScopedInstanceStore).toBe(observed.storeHandedToWork);
        expect(observed.frame?.parentFrame).toBeNull();
        expect(RequestScope.currentFrame()).toBeNull();
    });

    test("when work resolves, the store is disposed with the completed outcome", async () => {
        const container = createTestServiceContainer();

        const observed = await container.runInScope((store) => observeScope(store));

        expect(observed.storeHandedToWork.isDisposed).toBe(true);
        expect(observed.disposalOutcomes).toEqual([{ outcome: "completed" }]);
    });

    test("when work throws, the store is disposed with failed: threw, and the same error propagates", async () => {
        const container = createTestServiceContainer();
        const failure = new OutOfBandFailure();
        const observations: ObservedScope[] = [];

        const rejection = await rejectionOf(async () => await container.runInScope(async (store) =>
        {
            observations.push(observeScope(store));
            await Promise.resolve();

            throw failure;
        }));

        expect(rejection).toBe(failure);
        expect(observations.map((observation) => observation.disposalOutcomes)).toEqual([[{ outcome: "failed", reason: "threw" }]]);
    });

    test("a synchronous throw ends the scope the same way", async () => {
        const container = createTestServiceContainer();
        const failure = new OutOfBandFailure();
        const observations: ObservedScope[] = [];

        const rejection = await rejectionOf(async () => await container.runInScope((store) =>
        {
            observations.push(observeScope(store));

            throw failure;
        }));

        expect(rejection).toBe(failure);
        expect(observations.map((observation) => observation.disposalOutcomes)).toEqual([[{ outcome: "failed", reason: "threw" }]]);
    });

    test("called while a request runs, it opens an independent scope: no parent, a chain of one, and the request's store untouched", async () => {
        const container = createTestServiceContainer();
        const requestFrame: RequestScopeFrame = {
            requestScopedInstanceStore: container.createRequestScopedInstanceStore(),
            channel: RequestScopeChannel.HTTP,
            channelContext: {},
            parentFrame: null,
        };

        const observed = await RequestScope.run(requestFrame, async () =>
        {
            const observation = await container.runInScope((store) => observeScope(store));

            expect(RequestScope.currentFrame()).toBe(requestFrame);

            return observation;
        });

        expect(observed.frame?.parentFrame).toBeNull();
        expect(observed.chainLength).toBe(1);
        expect(observed.storeHandedToWork).not.toBe(requestFrame.requestScopedInstanceStore);
        expect(requestFrame.requestScopedInstanceStore.isDisposed).toBe(false);
    });

    test("a request-scoped service resolved twice through the store it hands work is one instance, and another run gets another", async () => {
        const container = createTestServiceContainer();
        container.requestScoped(VisitCounter, VisitCounter);

        const firstRun = await container.runInScope(async (store) => [
            await container.resolve(VisitCounter, store),
            await container.resolve(VisitCounter, store),
        ]);
        const secondRun = await container.runInScope(async (store) => await container.resolve(VisitCounter, store));

        expect(firstRun[0]).toBe(firstRun[1]!);
        expect(secondRun).not.toBe(firstRun[0]!);
    });

    test("a disposed container refuses to start the scope, before work runs", async () => {
        const container = createTestServiceContainer();
        const workRuns: string[] = [];

        container.dispose();

        const refusal = await rejectionOf(async () => await container.runInScope(() =>
        {
            workRuns.push("ran");
        }));

        expect(refusal).toBeInstanceOf(ContainerDisposedError);
        expect(workRuns).toEqual([]);
    });
});
