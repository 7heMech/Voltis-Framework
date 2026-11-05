// Composed over `live-app` as `shared/Domain/DomainEvent.ts`.
import { DomainEvent as FrameworkDomainEvent } from "@voltis/modules/Domain/main";

// The app-level base for domain events, as a new app's shared tree
// declares it.
export abstract class DomainEvent extends FrameworkDomainEvent
{
}
