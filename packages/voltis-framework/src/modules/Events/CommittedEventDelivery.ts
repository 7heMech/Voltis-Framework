import type { DispatchableEvent } from "#voltis/modules/Events/DispatchableEvent";

/**
 * The dispatcher's routines a `CommittedEventDelivery` calls, one per
 * method, named for the method that calls it.
 */
export type CommittedEventDeliveryRoutines = {
    readonly requireDeclarable: (event: unknown) => void;
    readonly requireReleasable: (event: DispatchableEvent) => void;
    readonly releaseDomainEvent: (event: DispatchableEvent) => Promise<void>;
    readonly deliverDeclared: (event: DispatchableEvent) => Promise<void>;
    readonly dispatchDeclaredAtOnce: (events: readonly unknown[]) => Promise<void>;
};

/**
 * The handle `EventDispatcher.connectUnitOfWork()` returns, once per
 * boot, to the unit of work it connects: the one path that delivers
 * domain events, and the path that delivers the events a commit or a
 * transaction declared — once the commit has stood, or at once for a
 * commit outside any request scope and any transaction, which has nothing
 * to wait for.
 *
 * A listener that fails after a commit has stood fails after the write
 * did, so the failure is rethrown as `EventDeliveryFailedError`, naming
 * the listener and the event; one that fails at once is rethrown as it
 * is, as `dispatch()` rethrows it.
 *
 * Both paths refuse, as `dispatch()` does, a delivery before the
 * dispatcher is ready, after it closed at shutdown, and one from work
 * whose request scope has ended — a commit left unawaited that settled
 * after its request (`RequestScopeEndedError`).
 *
 * Not exported from the module's barrel: it is the unit of work's.
 */
export class CommittedEventDelivery
{
    public static readonly displayName: string = "CommittedEventDelivery";

    public constructor(private readonly routines: CommittedEventDeliveryRoutines) {}

    /**
     * Refuses what a commit or a transaction cannot declare, before it
     * sends any SQL: something that is not an event
     * (`InvalidEventError`); a domain event
     * (`DomainEventDispatchError`), which only its own commit releases;
     * an event holding an object the ORM handed out
     * (`EventPayloadError`); and an event the queue could not carry to a
     * queued listener of its class, with the queue's own error. Each
     * event is checked again as its delivery starts, since it may have
     * changed since this check.
     */
    public requireDeclarable(event: unknown): void
    {
        this.routines.requireDeclarable(event);
    }

    /**
     * Refuses, before the commit that would release it sends any SQL, what
     * its release would refuse once the commit stood: a domain event
     * holding an object the ORM handed out (`EventPayloadError`), and one
     * that reaches a queued listener, through a listener registered for an
     * ancestor class such as `DispatchableEvent` (`QueuedDomainEventError`).
     * An event of a class nothing listens to is not looked at.
     */
    public requireReleasable(event: DispatchableEvent): void
    {
        this.routines.requireReleasable(event);
    }

    /**
     * Delivers a domain event its commit released, stamped with its
     * aggregate's id. Refuses an event that is not a domain event, and
     * one already released.
     */
    public async releaseDomainEvent(event: DispatchableEvent): Promise<void>
    {
        await this.routines.releaseDomainEvent(event);
    }

    /**
     * Delivers an event declared on a commit or a transaction, once that
     * commit has stood. Refuses a domain event, which only its own
     * commit releases.
     */
    public async deliverDeclared(event: DispatchableEvent): Promise<void>
    {
        await this.routines.deliverDeclared(event);
    }

    /**
     * Dispatches the events declared on a commit outside any request
     * scope and any transaction, at once, since it has nothing to wait
     * for. Every event is checked before any is delivered, so a list
     * holding something `dispatch()` would refuse delivers none; then
     * each is delivered in turn, a listener's failure rethrown as it is,
     * since no commit has stood.
     */
    public async dispatchDeclaredAtOnce(events: readonly unknown[]): Promise<void>
    {
        await this.routines.dispatchDeclaredAtOnce(events);
    }
}
