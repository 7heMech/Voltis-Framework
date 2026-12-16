import type { DispatchableEvent } from "#voltis/modules/Events/DispatchableEvent";
import type { EventConstructor } from "#voltis/modules/Events/Types/EventConstructor";

/**
 * An application event class that can publish a domain event: it
 * declares, with a static `from()`, how it is built from one.
 * `from` is typed as a function property so its parameter is checked
 * strictly — publishing a domain event through a class whose `from()`
 * takes another fails to compile.
 */
export type PublishableEventClass<SourceEventType extends DispatchableEvent, TargetEventType extends DispatchableEvent> =
    EventConstructor<TargetEventType> & {
        readonly from: (event: SourceEventType) => TargetEventType;
    };
