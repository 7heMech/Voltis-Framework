// Composed over `live-app` as `modules/Ledger/Application/Events/AccountOpenedEvent.ts`.
import { ApplicationEvent } from "../../../../shared/Application/Events/ApplicationEvent";
import type { AccountOpened } from "../../Domain/Events/AccountOpened";

// The module's public announcement of an opened account, which other
// modules listen to, built from the domain event once it is released.
export class AccountOpenedEvent extends ApplicationEvent
{
    public constructor(
        public readonly accountId: number,
        public readonly owner: string,
    )
    {
        super();
    }

    public static from(event: AccountOpened): AccountOpenedEvent
    {
        return new AccountOpenedEvent(Number(event.getAggregateId()), event.owner);
    }
}
