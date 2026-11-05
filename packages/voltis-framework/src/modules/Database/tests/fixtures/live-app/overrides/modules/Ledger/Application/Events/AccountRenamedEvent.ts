// Composed over `live-app` as `modules/Ledger/Application/Events/AccountRenamedEvent.ts`.
import { ApplicationEvent } from "../../../../shared/Application/Events/ApplicationEvent";
import type { AccountRenamed } from "../../Domain/Events/AccountRenamed";

// The module's public announcement that an account changed hands.
export class AccountRenamedEvent extends ApplicationEvent
{
    public constructor(
        public readonly accountId: number,
        public readonly owner: string,
    )
    {
        super();
    }

    public static from(event: AccountRenamed): AccountRenamedEvent
    {
        return new AccountRenamedEvent(Number(event.getAggregateId()), event.owner);
    }
}
