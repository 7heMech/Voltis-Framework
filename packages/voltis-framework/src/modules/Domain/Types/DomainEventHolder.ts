import type { DomainEvent } from "@voltis/modules/Domain/DomainEvent";
import type { DomainEventProtocol } from "@voltis/modules/Domain/Internal/DomainEventProtocol";

/**
 * Any object holding domain events under the domain event protocol: an
 * `AggregateRoot` from any bundle copy, recognised by its three
 * protocol methods rather than by class.
 */
export type DomainEventHolder = {
    [DomainEventProtocol.HELD](): readonly DomainEvent[];
    [DomainEventProtocol.TAKE](events: readonly DomainEvent[]): readonly DomainEvent[];
    [DomainEventProtocol.RESTORE](events: readonly DomainEvent[]): void;
};
