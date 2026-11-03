import { DomainEvent as FrameworkDomainEvent } from 'voltis/domain';

// The app-level extension point for domain events. The framework base
// stamps each event with an id and the instant it occurred, and the
// commit that writes the aggregate recording it releases it to its
// listeners, with that aggregate's id.
export abstract class DomainEvent extends FrameworkDomainEvent
{
}
