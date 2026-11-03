import type { DispatchableEvent } from "@voltis/modules/Events/DispatchableEvent";

/**
 * The handle `EventDispatcher.connectUnitOfWork()` returns, once per
 * boot, to the unit of work it connects: the one path that delivers
 * domain events, and the path that delivers the events a commit or a
 * transaction declared. It is called once a commit has stood.
 *
 * A listener that fails here fails after the write has stood, so the
 * failure is rethrown as `EventDeliveryFailedError`, naming the
 * listener and the event.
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

    private readonly requireDeclarableByDispatcher: (event: unknown) => void;

    public constructor(
        releaseThroughDispatcher: (event: DispatchableEvent) => Promise<void>,
        deliverDeclaredThroughDispatcher: (event: DispatchableEvent) => Promise<void>,
        requireDeclarableByDispatcher: (event: unknown) => void
    )
    {
        this.releaseThroughDispatcher = releaseThroughDispatcher;
        this.deliverDeclaredThroughDispatcher = deliverDeclaredThroughDispatcher;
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
}
