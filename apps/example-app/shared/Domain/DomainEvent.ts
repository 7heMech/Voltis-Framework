import { DomainEvent as FrameworkDomainEvent } from 'voltis/domain';

// The app-level extension point for domain events. The framework base
// stamps each event with the instant it occurred.
export abstract class DomainEvent extends FrameworkDomainEvent
{
    // TODO: eventName, aggregate id, metadata support — with the Events module.
}
