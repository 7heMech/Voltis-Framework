import { DomainEvent } from "../../../../shared/Domain/DomainEvent";

// A domain event, which stays inside its module: a queued listener is
// never registered for it, and never receives it.
export class AccountClosed extends DomainEvent
{
    public constructor(public readonly accountId: string)
    {
        super();
    }
}
