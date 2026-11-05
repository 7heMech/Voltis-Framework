// Composed over `live-app` as `modules/Ledger/Domain/Events/AccountOpened.ts`.
import { DomainEvent } from "../../../../shared/Domain/DomainEvent";

// An account was opened for this owner. Its id is the database's, stamped
// on the event by the commit that releases it.
export class AccountOpened extends DomainEvent
{
    public constructor(public readonly owner: string)
    {
        super();
    }
}
