import { DomainEvent as FrameworkDomainEvent } from "@voltis/modules/Domain/DomainEvent";

// The app-level base for domain events, as a new app's shared tree
// declares it: concrete domain events extend this, never the framework's
// DomainEvent directly.
export abstract class DomainEvent extends FrameworkDomainEvent
{
}
