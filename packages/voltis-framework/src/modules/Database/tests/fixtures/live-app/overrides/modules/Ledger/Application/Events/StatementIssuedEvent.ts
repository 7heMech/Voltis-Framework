// Composed over `live-app` as `modules/Ledger/Application/Events/StatementIssuedEvent.ts`.
import { ApplicationEvent } from "../../../../shared/Application/Events/ApplicationEvent";

// A statement was issued: the event commits and transactions declare.
export class StatementIssuedEvent extends ApplicationEvent
{
    public constructor(
        public readonly accountId: number,
        public readonly owner: string,
    )
    {
        super();
    }
}
