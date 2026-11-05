import { describe, expect, test } from "bun:test";

import { ApplicationEvent } from "@voltis/modules/Application/ApplicationEvent";
import { DomainEvent } from "@voltis/modules/Domain/DomainEvent";
import { GarbageCollectionProbe } from "@voltis/modules/Testing/Internal/Assertions/GarbageCollectionProbe";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { TestEventDispatcher } from "@voltis/modules/Testing/Internal/Events/TestEventDispatcher";

/**
 * The dispatcher lives as long as the application and serves every
 * request, so it must keep nothing of an event once the event has been
 * delivered: not the event, and not its payload. The released-events
 * set, which refuses a domain event released twice, holds its entries
 * weakly for this reason. Each case holds the dispatcher to its end, so
 * an event can go only if the dispatcher let go of it.
 */

/**
 * Longer than the probe's ten-second window, so a leak fails on its
 * assertion, not on the runner's timeout.
 */
const COLLECTION_TIMEOUT_MS = 20_000;

class ReportGeneratedEvent extends ApplicationEvent
{
    public constructor(public readonly payload: readonly number[])
    {
        super();
    }
}

class InvoiceIssued extends DomainEvent
{
    public constructor(public readonly payload: readonly number[])
    {
        super();
    }
}

describe("what the dispatcher keeps of a delivered event", () => {
    test("a dispatched event, and the payload it carries, are collectable once every listener has run", async () => {
        const deliveredCount = { count: 0 };
        const dispatcher = TestEventDispatcher.build(createTestServiceContainer(), (events) => events.listen(ReportGeneratedEvent, () =>
        {
            deliveredCount.count += 1;
        }));

        const stillHeld = await GarbageCollectionProbe.earlierRunsStillHeld(async () =>
        {
            const event = new ReportGeneratedEvent(Array.from({ length: 1_000 }, (_, index) => index));

            await dispatcher.dispatch(event);

            return new WeakRef(event);
        });

        expect(stillHeld).toEqual([]);
        expect(deliveredCount.count).toBe(5);
        expect(dispatcher.hasListeners(ReportGeneratedEvent)).toBe(true);
    }, COLLECTION_TIMEOUT_MS);

    test("a released domain event is collectable once delivered: the set that refuses a second release keeps nothing", async () => {
        const deliveredCount = { count: 0 };
        const dispatcher = TestEventDispatcher.build(createTestServiceContainer(), (events) => events.listen(InvoiceIssued, () =>
        {
            deliveredCount.count += 1;
        }));
        const delivery = dispatcher.connectUnitOfWork();

        const stillHeld = await GarbageCollectionProbe.earlierRunsStillHeld(async () =>
        {
            const event = new InvoiceIssued(Array.from({ length: 1_000 }, (_, index) => index));

            await delivery.releaseDomainEvent(event);

            return new WeakRef(event);
        });

        expect(stillHeld).toEqual([]);
        expect(deliveredCount.count).toBe(5);
        expect(dispatcher.hasListeners(InvoiceIssued)).toBe(true);
    }, COLLECTION_TIMEOUT_MS);
});
