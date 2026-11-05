// Composed over `live-app` as `modules/Ledger/Domain/Events/AccountRenamed.ts`.
import { DomainEvent } from "../../../../shared/Domain/DomainEvent";

// An account passed to this owner.
export class AccountRenamed extends DomainEvent
{
    public constructor(public readonly owner: string)
    {
        super();
    }
}
