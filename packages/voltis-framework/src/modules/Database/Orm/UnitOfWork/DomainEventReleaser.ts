import { DomainBridge } from "@voltis/modules/Database/Orm/Internal/DomainBridge";
import type { CommitEventCapture } from "@voltis/modules/Database/Orm/Types/CommitEventCapture";
import type { CommitOptions } from "@voltis/modules/Database/Orm/Types/CommitOptions";
import type { CommitPlan } from "@voltis/modules/Database/Orm/Types/CommitPlan";
import type { RollbackJournal } from "@voltis/modules/Database/Orm/UnitOfWork/RollbackJournal";
import type { TransactionHook } from "@voltis/modules/Database/Types/TransactionHook";
import type { DomainEvent } from "@voltis/modules/Domain/DomainEvent";
import type { DomainEventHolder } from "@voltis/modules/Domain/Types/DomainEventHolder";
import type { EntityKey } from "@voltis/modules/Domain/Types/EntityKey";
import type { CommittedEventDelivery } from "@voltis/modules/Events/CommittedEventDelivery";
import type { DispatchableEvent } from "@voltis/modules/Events/DispatchableEvent";

/**
 * Turns what a commit hands on as events into after-commit hooks: the
 * domain events of the aggregates it writes, and the events declared on
 * the `commit()` or `transactional()` call. Each hook delivers one
 * event through the path the Events module gives the unit of work, the
 * only path that releases a domain event.
 *
 * A commit counts each aggregate root's events when it is planned. Once
 * its writes stand it takes at most that many from each root it wrote
 * or tracks, oldest first, stamps them with the root's id, and hands
 * back one hook per event, ahead of the declared events'; a root it did
 * neither for, a new one it wrote nothing for, keeps its events. Inside
 * a transaction, the undo that puts a root's events back, unstamped,
 * is recorded before they are taken, so a rollback of the commit leaves
 * them for the next one. Taking the events delivers nothing: a failure
 * to deliver one, or a declared function that throws, surfaces from its
 * hook, under the after-commit failure mode.
 *
 * A commit whose outcome is unknown delivers nothing: its events are
 * dropped, so a retried commit releases none twice.
 */
export class DomainEventReleaser
{
    public static readonly displayName: string = "DomainEventReleaser";

    private readonly delivery: CommittedEventDelivery;

    public constructor(delivery: CommittedEventDelivery)
    {
        this.delivery = delivery;
    }

    /**
     * Refuses, before any SQL, a declared array holding something that
     * is not an event, or a domain event. A function is checked when it
     * is called, each event as its hook delivers it.
     */
    public requireDeclarable(declaredEvents: CommitOptions["events"]): void
    {
        if (declaredEvents === undefined || typeof declaredEvents === "function")
        {
            return;
        }

        for (const declaredEvent of declaredEvents)
        {
            this.delivery.requireDeclarable(declaredEvent);
        }
    }

    /**
     * What `plan` hands on as events, captured in the synchronous step
     * that planned it: each aggregate root it takes with the number of
     * events it holds now, and a copy of a declared array, so a later
     * change to the caller's array changes nothing.
     */
    public capture(plan: CommitPlan, declaredEvents: CommitOptions["events"]): CommitEventCapture
    {
        const countedRoots: CommitEventCapture["countedRoots"][number][] = [];

        for (const committedEntry of plan.committedEntries)
        {
            const stagedObject = committedEntry.stagedObject;

            if (committedEntry.binding.mapping === "row" || DomainBridge.holdsDomainEvents(stagedObject) === false)
            {
                continue;
            }

            const eventCount = DomainBridge.countDomainEvents(stagedObject);

            if (eventCount > 0)
            {
                countedRoots.push({ root: stagedObject, eventCount: eventCount });
            }
        }

        return { countedRoots: countedRoots, declaredEvents: DomainEventReleaser.captureDeclaration(declaredEvents) };
    }

    /**
     * Dispatches the events declared on a commit outside any request
     * scope, which writes nothing: an array as it is, a function called
     * now. Every event is checked before any is delivered, so a list
     * holding a domain event or a non-event delivers none, and a
     * listener's failure is rethrown as it is.
     */
    public async dispatchOutsideAnyScope(declaredEvents: CommitOptions["events"]): Promise<void>
    {
        if (declaredEvents === undefined)
        {
            return;
        }

        const events = typeof declaredEvents === "function" ? declaredEvents() : declaredEvents;

        await this.delivery.dispatchDeclaredAtOnce([...events]);
    }

    /** Whether a commit hands on any event: a counted root, or a declaration. */
    public static handsOnEvents(capture: CommitEventCapture): boolean
    {
        return capture.countedRoots.length > 0 || capture.declaredEvents !== null;
    }

    /**
     * The hooks that deliver what a commit whose writes stand hands on,
     * in order: each released root's events, in commit order, then the
     * declared events. `wasWrittenOrTracked` says whether the commit wrote
     * a root or tracks it now. `journal` records each root's undo before
     * its events are taken; a standing commit's records nothing.
     */
    public release(
        capture: CommitEventCapture,
        wasWrittenOrTracked: (root: object) => boolean,
        journal: RollbackJournal
    ): readonly TransactionHook[]
    {
        const hooks: TransactionHook[] = [];

        for (const countedRoot of capture.countedRoots)
        {
            const identity = DomainBridge.identityOf(countedRoot.root);

            if (identity.state !== "assigned" || wasWrittenOrTracked(countedRoot.root) === false)
            {
                continue;
            }

            hooks.push(...this.releaseFrom(countedRoot.root, identity.id, countedRoot.eventCount, journal));
        }

        hooks.push(...this.declaredEventHooksFor(capture.declaredEvents));

        return hooks;
    }

    /**
     * The hooks that deliver events declared on a `transactional()` call,
     * one per event, in order.
     */
    public declaredEventHooks(declaredEvents: readonly DispatchableEvent[]): readonly TransactionHook[]
    {
        return declaredEvents.map((declaredEvent) => this.deliveryHookFor(declaredEvent));
    }

    /**
     * For a commit whose outcome is unknown: takes the counted events off
     * every root, written or not, and delivers none. Returns how many
     * events were dropped: the domain events, and the events declared in
     * an array; a declared function is never called.
     */
    public drop(capture: CommitEventCapture): number
    {
        let droppedEventCount = 0;

        for (const countedRoot of capture.countedRoots)
        {
            droppedEventCount += DomainBridge.takeDomainEvents(countedRoot.root, countedRoot.eventCount).length;
        }

        if (capture.declaredEvents !== null && typeof capture.declaredEvents !== "function")
        {
            droppedEventCount += capture.declaredEvents.length;
        }

        return droppedEventCount;
    }

    /**
     * How many events a commit hands on, counted without touching an
     * aggregate: the events each root held when the commit was planned,
     * and the events declared in an array; a declared function is never
     * called. For a commit whose request scope ended while it ran, whose
     * objects are no longer usable.
     */
    public countHandedOn(capture: CommitEventCapture): number
    {
        const domainEventCount = capture.countedRoots.reduce((count, countedRoot) => count + countedRoot.eventCount, 0);
        const declaredEventCount = capture.declaredEvents === null || typeof capture.declaredEvents === "function"
            ? 0
            : capture.declaredEvents.length;

        return domainEventCount + declaredEventCount;
    }

    /**
     * A declared array is copied, so a later change to the caller's
     * array changes nothing; a function is kept, to be called once the
     * writes stand.
     */
    private static captureDeclaration(declaredEvents: CommitOptions["events"]): CommitEventCapture["declaredEvents"]
    {
        if (declaredEvents === undefined)
        {
            return null;
        }

        if (typeof declaredEvents === "function")
        {
            return declaredEvents;
        }

        return [...declaredEvents];
    }

    private releaseFrom(root: DomainEventHolder, aggregateId: EntityKey, eventCount: number, journal: RollbackJournal): readonly TransactionHook[]
    {
        let takenEvents: readonly DomainEvent[] = [];

        // Recorded before the events are taken: a rollback that undoes
        // the commit puts them back, unstamped, in front of any the root
        // recorded since.
        journal.record(() =>
        {
            for (const takenEvent of takenEvents)
            {
                DomainBridge.unstampDomainEvent(takenEvent);
            }

            DomainBridge.restoreDomainEvents(root, takenEvents);

            return undefined;
        });

        takenEvents = DomainBridge.takeDomainEvents(root, eventCount);

        for (const takenEvent of takenEvents)
        {
            DomainBridge.stampDomainEvent(takenEvent, aggregateId);
        }

        return takenEvents.map((takenEvent) => async () =>
        {
            await this.delivery.releaseDomainEvent(takenEvent);
        });
    }

    /**
     * The hooks for a commit's declared events. A function is called
     * here, in the committing code's frame once the writes stand, where
     * the objects it reads are readable and an id the database assigned
     * is set; one that throws becomes a hook that throws, so the failure
     * follows the after-commit failure mode, as a failed delivery does.
     */
    private declaredEventHooksFor(declaredEvents: CommitEventCapture["declaredEvents"]): readonly TransactionHook[]
    {
        if (declaredEvents === null)
        {
            return [];
        }

        if (typeof declaredEvents !== "function")
        {
            return this.declaredEventHooks(declaredEvents);
        }

        let calledEvents: readonly DispatchableEvent[];

        try
        {
            calledEvents = [...declaredEvents()];
        }
        catch (declarationFailure)
        {
            return [async () =>
            {
                throw declarationFailure;
            }];
        }

        return this.declaredEventHooks(calledEvents);
    }

    private deliveryHookFor(declaredEvent: DispatchableEvent): TransactionHook
    {
        return async () =>
        {
            await this.delivery.deliverDeclared(declaredEvent);
        };
    }
}
