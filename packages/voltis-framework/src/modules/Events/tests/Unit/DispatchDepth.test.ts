import { describe, expect, test } from "bun:test";

import { ApplicationEvent } from "#voltis/modules/Application/ApplicationEvent";
import { DomainEvent } from "#voltis/modules/Domain/DomainEvent";
import { EventDispatchDepthExceededError } from "#voltis/modules/Events/Errors/EventDispatchDepthExceededError";
import { DispatchChain } from "#voltis/modules/Events/Internal/DispatchChain";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { TestEventDispatcher } from "#voltis/modules/Testing/Internal/Events/TestEventDispatcher";
import { runInTestRequestScope } from "#voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { CommittedEventDelivery } from "#voltis/modules/Events/CommittedEventDelivery";
import type { EventDispatcher } from "#voltis/modules/Events/EventDispatcher";

/**
 * The guard against dispatch cycles. Every `await` resets the call
 * stack, so events whose listeners dispatch each other never overflow
 * it: they loop for ever, freezing the process when no listener
 * yields. A chain of nested deliveries is therefore limited to
 * `DispatchChain.MAXIMUM_DISPATCH_DEPTH`, whatever nests it — a
 * listener's dispatch, a release or a declared delivery inside a
 * listener, a publication — while separate chains, and dispatches made
 * one after another, never add to each other's depth.
 */

const MAXIMUM_DEPTH = DispatchChain.MAXIMUM_DISPATCH_DEPTH;

class CountdownEvent extends ApplicationEvent
{
    public constructor(public readonly remaining: number)
    {
        super();
    }
}

class PingEvent extends ApplicationEvent {}

class PongEvent extends ApplicationEvent {}

class UnheardEvent extends ApplicationEvent {}

class OpeningEvent extends ApplicationEvent {}

class StockReserved extends DomainEvent {}

class StockReservedEvent extends ApplicationEvent
{
    public static from(_event: StockReserved): StockReservedEvent
    {
        return new StockReservedEvent();
    }
}

/**
 * Stops a cycle the guard misses, by failing once it has passed any
 * depth the guard allows. Listeners that never yield starve the runner's
 * timeout, so without this a regression hangs the whole run rather than
 * failing its case.
 */
class CycleFuse
{
    private deliveryCount: number = 0;

    public countDelivery(): void
    {
        this.deliveryCount += 1;

        if (this.deliveryCount > MAXIMUM_DEPTH * 2)
        {
            throw new Error("the cycle ran past the depth limit: nothing stopped it");
        }
    }
}

/**
 * A dispatcher whose `CountdownEvent` listener dispatches the next
 * countdown until it reaches one, counting each delivery: a countdown
 * from N is a chain of N nested deliveries.
 */
function countdownDispatcher(deliveries: { count: number }): EventDispatcher
{
    let dispatcher: EventDispatcher | null = null;

    dispatcher = TestEventDispatcher.build(createTestServiceContainer(), (events) => events.listen(CountdownEvent, async (event) =>
    {
        deliveries.count += 1;

        if (event.remaining > 1)
        {
            await dispatcher!.dispatch(new CountdownEvent(event.remaining - 1));
        }
    }));

    return dispatcher;
}

/** The depth refusal behind a failure, which a commit path may have wrapped. */
function depthRefusalIn(failure: unknown): EventDispatchDepthExceededError | null
{
    let current: unknown = failure;

    while (current instanceof Error)
    {
        if (current instanceof EventDispatchDepthExceededError)
        {
            return current;
        }

        current = current.cause;
    }

    return null;
}

describe("the dispatch depth guard", () => {
    test("a chain of exactly the maximum depth completes, and one delivery more is refused", async () => {
        const allowed = { count: 0 };

        await countdownDispatcher(allowed).dispatch(new CountdownEvent(MAXIMUM_DEPTH));

        expect(allowed.count).toBe(MAXIMUM_DEPTH);

        const refused = { count: 0 };
        const refusal = await FailureCapture.rejection(
            () => countdownDispatcher(refused).dispatch(new CountdownEvent(MAXIMUM_DEPTH + 1)),
            EventDispatchDepthExceededError
        );

        expect(refusal.maximumDepth).toBe(MAXIMUM_DEPTH);
        // The refused delivery never reached its listener.
        expect(refused.count).toBe(MAXIMUM_DEPTH);
    });

    test("a chain one short of the maximum completes: legitimate recursion below the limit is never refused", async () => {
        const deliveries = { count: 0 };

        await countdownDispatcher(deliveries).dispatch(new CountdownEvent(MAXIMUM_DEPTH - 1));

        expect(deliveries.count).toBe(MAXIMUM_DEPTH - 1);
    });

    test("a cycle stops at the limit, and the refusal names the chain's most recent events, so the cycle reads off it", async () => {
        const fuse = new CycleFuse();
        let dispatcher: EventDispatcher | null = null;

        dispatcher = TestEventDispatcher.build(createTestServiceContainer(), (events) =>
        {
            events.listen(PingEvent, async () =>
            {
                fuse.countDelivery();
                await dispatcher!.dispatch(new PongEvent());
            });
            events.listen(PongEvent, async () =>
            {
                fuse.countDelivery();
                await dispatcher!.dispatch(new PingEvent());
            });
        });

        const refusal = await FailureCapture.rejection(() => dispatcher!.dispatch(new PingEvent()), EventDispatchDepthExceededError);

        // The eight most recent deliveries, then the one refused: the
        // hundredth delivery was a PongEvent, so the refused one is a Ping.
        expect(refusal.recentEventNames).toEqual([
            "PingEvent", "PongEvent", "PingEvent", "PongEvent", "PingEvent", "PongEvent", "PingEvent", "PongEvent", "PingEvent",
        ]);
        expect(refusal.message).toContain("PingEvent → PongEvent → PingEvent");
        expect(refusal.message).toContain("passed 100 levels");
    });

    test("the refusal names the end of the chain, never its start: the event that opened a long chain has dropped out of it", async () => {
        const fuse = new CycleFuse();
        let dispatcher: EventDispatcher | null = null;

        dispatcher = TestEventDispatcher.build(createTestServiceContainer(), (events) =>
        {
            events.listen(OpeningEvent, async () => await dispatcher!.dispatch(new PingEvent()));
            events.listen(PingEvent, async () =>
            {
                fuse.countDelivery();
                await dispatcher!.dispatch(new PingEvent());
            });
        });

        const refusal = await FailureCapture.rejection(() => dispatcher!.dispatch(new OpeningEvent()), EventDispatchDepthExceededError);

        expect(refusal.recentEventNames).toEqual(Array.from({ length: 9 }, () => "PingEvent"));
    });

    test("the chain lives in one storage on globalThis under its Symbol.for key, so a dispatch through another copy of the framework sees it", async () => {
        const chainsSeenThroughTheKey: number[] = [];
        const dispatcher = TestEventDispatcher.build(createTestServiceContainer(), (events) => events.listen(PingEvent, () =>
        {
            // What another bundle copy's DispatchChain reads: the box on
            // globalThis, never a module-scoped variable of this copy.
            const box = Reflect.get(globalThis, Symbol.for("voltis.framework.DispatchChain.storage")) as {
                readonly storage: { getStore(): readonly unknown[] | undefined };
            };

            chainsSeenThroughTheKey.push(box.storage.getStore()?.length ?? 0);
        }));

        await dispatcher.dispatch(new PingEvent());

        expect(chainsSeenThroughTheKey).toEqual([1]);
    });

    test("the chain is empty again once the outermost dispatch returns", async () => {
        const chainsSeen: number[] = [];
        const dispatcher = TestEventDispatcher.build(createTestServiceContainer(), (events) => events.listen(PingEvent, () =>
        {
            chainsSeen.push(DispatchChain.current().length);
        }));

        await dispatcher.dispatch(new PingEvent());

        expect(chainsSeen).toEqual([1]);
        expect(DispatchChain.current()).toEqual([]);
    });

    describe("what nests, and what does not", () => {
        test("releases, declared deliveries and publications made inside a listener all nest, so a cycle through them stops too", async () => {
            const fuse = new CycleFuse();
            let delivery: CommittedEventDelivery | null = null;
            let dispatcher: EventDispatcher | null = null;

            // PingEvent → (released) StockReserved → (published) StockReservedEvent
            // → (declared) PongEvent → (dispatched) PingEvent → …
            dispatcher = TestEventDispatcher.build(createTestServiceContainer(), (events) =>
            {
                events.listen(PingEvent, async () =>
                {
                    fuse.countDelivery();
                    await delivery!.releaseDomainEvent(new StockReserved());
                });
                events.publish(StockReserved, StockReservedEvent);
                events.listen(StockReservedEvent, async () => await delivery!.deliverDeclared(new PongEvent()));
                events.listen(PongEvent, async () => await dispatcher!.dispatch(new PingEvent()));
            });
            delivery = dispatcher.connectUnitOfWork();

            const failure = await FailureCapture.rejection(() => dispatcher!.dispatch(new PingEvent()));
            const refusal = depthRefusalIn(failure);

            expect(refusal).not.toBeNull();
            expect(refusal!.recentEventNames).toContain("StockReserved");
            expect(refusal!.recentEventNames).toContain("StockReservedEvent");
            expect(refusal!.recentEventNames).toContain("PongEvent");
        });

        test("concurrent chains never add to each other's depth: two requests' chains of 60 run side by side", async () => {
            const firstRequest = { count: 0 };
            const secondRequest = { count: 0 };
            const firstDispatcher = countdownDispatcher(firstRequest);
            const secondDispatcher = countdownDispatcher(secondRequest);

            await Promise.all([
                runInTestRequestScope(async () => await firstDispatcher.dispatch(new CountdownEvent(60))),
                runInTestRequestScope(async () => await secondDispatcher.dispatch(new CountdownEvent(60))),
            ]);

            expect([firstRequest.count, secondRequest.count]).toEqual([60, 60]);
        });

        test("dispatches made one after another inside one listener are siblings, each one level deeper than the listener, never deeper than each other", async () => {
            const chainsSeen: number[] = [];
            let dispatcher: EventDispatcher | null = null;

            dispatcher = TestEventDispatcher.build(createTestServiceContainer(), (events) =>
            {
                events.listen(PingEvent, async () =>
                {
                    // Far more siblings than the limit: depth is nesting, not count.
                    for (let sibling = 0; sibling < MAXIMUM_DEPTH * 2; sibling += 1)
                    {
                        await dispatcher!.dispatch(new PongEvent());
                    }
                });
                events.listen(PongEvent, () =>
                {
                    chainsSeen.push(DispatchChain.current().length);
                });
            });

            await dispatcher.dispatch(new PingEvent());

            expect(chainsSeen).toHaveLength(MAXIMUM_DEPTH * 2);
            expect(new Set(chainsSeen)).toEqual(new Set([2]));
        });

        test("an event no listener hears enters no chain, so dispatching one at the full depth is not refused, while a heard one is", async () => {
            const outcomes: string[] = [];
            let dispatcher: EventDispatcher | null = null;

            dispatcher = TestEventDispatcher.build(createTestServiceContainer(), (events) =>
            {
                events.listen(CountdownEvent, async (event) =>
                {
                    if (event.remaining > 1)
                    {
                        await dispatcher!.dispatch(new CountdownEvent(event.remaining - 1));

                        return;
                    }

                    // The deepest delivery: the chain holds the maximum.
                    await dispatcher!.dispatch(new UnheardEvent());
                    outcomes.push("unheard event dispatched");

                    const refusal = await FailureCapture.rejection(() => dispatcher!.dispatch(new PingEvent()), EventDispatchDepthExceededError);

                    outcomes.push(`heard event refused at ${refusal.maximumDepth}`);
                });
                events.listen(PingEvent, () => undefined);
            });

            await dispatcher.dispatch(new CountdownEvent(MAXIMUM_DEPTH));

            expect(outcomes).toEqual(["unheard event dispatched", "heard event refused at 100"]);
        });
    });
});
