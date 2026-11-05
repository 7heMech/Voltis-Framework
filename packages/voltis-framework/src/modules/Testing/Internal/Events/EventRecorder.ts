import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import { TransactionScope } from "@voltis/modules/Database/Transactions/TransactionScope";
import { readConstructorName } from "@voltis/modules/ExceptionHandling/readConstructorName";
import type { RequestScopeFrame } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import type { DispatchableEvent } from "@voltis/modules/Events/DispatchableEvent";
import type { ListenerClosure } from "@voltis/modules/Events/Types/ListenerClosure";

/** One delivery an {@link EventRecorder} listener heard. */
export type RecordedEventDelivery = {
    /** The label the listener was made with. */
    readonly listenerLabel: string;
    readonly event: DispatchableEvent;
    /** The event's class name, read minification-safely. */
    readonly eventName: string;
    /** Whether a transaction the delivery ran in was still unsettled. */
    readonly insideOpenTransaction: boolean;
    /** Whether the delivery ran inside a live request scope. */
    readonly insideLiveScope: boolean;
    /** The request scope frame the delivery ran in; `null` when it ran in none. */
    readonly frame: RequestScopeFrame | null;
    /**
     * What the recorder's `observe` option returned at the delivery;
     * `null` when the recorder was built without one.
     */
    readonly observation: string | null;
};

export type EventRecorderOptions = {
    /**
     * Read at each delivery, and kept beside it, for a suite that needs
     * the state of something else at that moment — the statements a fake
     * database had run, say.
     */
    readonly observe?: () => string;
};

/**
 * Records what listeners hear, for a suite that asserts on deliveries
 * rather than on what one listener did: each listener `listenerFor()`
 * makes records the event, its class, and whether it ran inside an open
 * transaction and a live request scope, in the order the deliveries
 * happened. `note()` marks the same timeline with anything else — an
 * after-commit callback running, a statement — so the order of
 * deliveries against other work reads off one list.
 */
export class EventRecorder
{
    public static readonly displayName: string = "EventRecorder";

    private readonly recordedDeliveries: RecordedEventDelivery[] = [];

    private readonly timelineEntries: string[] = [];

    public constructor(private readonly options: EventRecorderOptions = {})
    {
    }

    /**
     * A listener closure that records each event it hears under
     * `listenerLabel`; it is typed for any event, so it fits every
     * `listen()` call.
     */
    public listenerFor(listenerLabel: string): ListenerClosure<DispatchableEvent>
    {
        return (event: DispatchableEvent): void =>
        {
            this.recordDelivery(listenerLabel, event);
        };
    }

    /** Marks the timeline with `entry` at this moment. */
    public note(entry: string): void
    {
        this.timelineEntries.push(entry);
    }

    /** Every delivery so far, oldest first. */
    public deliveries(): readonly RecordedEventDelivery[]
    {
        return [...this.recordedDeliveries];
    }

    /**
     * Every delivery, as `"<listener label>: <event class>"`, and every
     * note, in the order they happened.
     */
    public timeline(): readonly string[]
    {
        return [...this.timelineEntries];
    }

    /** The events heard so far, oldest first, whoever heard them. */
    public events(): readonly DispatchableEvent[]
    {
        return this.recordedDeliveries.map((delivery) => delivery.event);
    }

    private recordDelivery(listenerLabel: string, event: DispatchableEvent): void
    {
        const eventName = readConstructorName(event.constructor);

        this.recordedDeliveries.push({
            listenerLabel: listenerLabel,
            event: event,
            eventName: eventName,
            insideOpenTransaction: TransactionScope.innermostActiveSession() !== null,
            insideLiveScope: RequestScope.hasActiveFrame(),
            frame: RequestScope.currentFrame(),
            observation: this.options.observe?.() ?? null,
        });
        this.timelineEntries.push(`${listenerLabel}: ${eventName}`);
    }
}
