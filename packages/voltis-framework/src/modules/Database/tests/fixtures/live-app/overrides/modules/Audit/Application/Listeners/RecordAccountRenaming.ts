// Composed over `live-app` as `modules/Audit/Application/Listeners/RecordAccountRenaming.ts`.
import { Listener } from "../../../../shared/Application/Listeners/Listener";
import type { AccountRenamedEvent } from "../../../Ledger/Application/Events/AccountRenamedEvent";
import { AuditEntryRepository } from "../../Infrastructure/Persistence/AuditEntryRepository";

// The same reaction to the event the Ledger module's publisher publishes.
export class RecordAccountRenaming extends Listener
{
    public constructor(private readonly entries: AuditEntryRepository)
    {
        super();
    }

    public async handle(event: AccountRenamedEvent): Promise<void>
    {
        this.entries.stage(this.entries.make({ note: `renamed ${event.accountId} to ${event.owner}` }));
        await this.commit();
    }
}
