import type { DispatchableEvent } from "@voltis/modules/Events/DispatchableEvent";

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

    private readonly releaseThroughDispatcher: (event: DispatchableEvent) => Promise<void>;

    private readonly deliverDeclaredThroughDispatcher: (event: DispatchableEvent) => Promise<void>;

    private readonly dispatchDeclaredAtOnceThroughDispatcher: (events: readonly unknown[]) => Promise<void>;

    private readonly requireDeclarableByDispatcher: (event: unknown) => void;

    public constructor(
        releaseThroughDispatcher: (event: DispatchableEvent) => Promise<void>,
        deliverDeclaredThroughDispatcher: (event: DispatchableEvent) => Promise<void>,
        dispatchDeclaredAtOnceThroughDispatcher: (events: readonly unknown[]) => Promise<void>,
        requireDeclarableByDispatcher: (event: unknown) => void
    )
    {
        this.releaseThroughDispatcher = releaseThroughDispatcher;
        this.deliverDeclaredThroughDispatcher = deliverDeclaredThroughDispatcher;
        this.dispatchDeclaredAtOnceThroughDispatcher = dispatchDeclaredAtOnceThroughDispatcher;
        this.requireDeclarableByDispatcher = requireDeclarableByDispatcher;
    }

    /**
     * Refuses what a commit or a transaction cannot declare, before it
     * sends any SQL: something that is not an event
     * (`InvalidEventError`), and a domain event
     * (`DomainEventDispatchError`), which only its own commit releases.
     */
    public requireDeclarable(event: unknown): void
    {
        this.requireDeclarableByDispatcher(event);
    }

    /**
     * Delivers a domain event its commit released, stamped with its
     * aggregate's id. Refuses an event that is not a domain event, and
     * one already released.
     */
    public async releaseDomainEvent(event: DispatchableEvent): Promise<void>
    {
        await this.releaseThroughDispatcher(event);
    }

    /**
     * Delivers an event declared on a commit or a transaction, once that
     * commit has stood. Refuses a domain event, which only its own
     * commit releases.
     */
    public async deliverDeclared(event: DispatchableEvent): Promise<void>
    {
        await this.deliverDeclaredThroughDispatcher(event);
    }

    /**
     * Dispatches the events declared on a commit outside any request
     * scope and any transaction, at once, since it has nothing to wait
     * for. Every event is checked before any is delivered, so a list
     * holding something that is not an event, or a domain event, delivers
     * none; then each is delivered in turn, a listener's failure rethrown
     * as it is, since no commit has stood.
     */
    public async dispatchDeclaredAtOnce(events: readonly unknown[]): Promise<void>
    {
        await this.dispatchDeclaredAtOnceThroughDispatcher(events);
    }
}
