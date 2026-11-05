// Composed over `live-app` as `modules/Audit/Application/Listeners/RecordAccountOpening.ts`.
import { Listener } from "../../../../shared/Application/Listeners/Listener";
import type { AccountOpenedEvent } from "../../../Ledger/Application/Events/AccountOpenedEvent";
import { AuditEntryRepository } from "../../Infrastructure/Persistence/AuditEntryRepository";

// Another module's reaction to the Ledger module's published event: a row
// of its own, written by a commit of its own, once the opening has stood.
export class RecordAccountOpening extends Listener
{
    public constructor(private readonly entries: AuditEntryRepository)
    {
        super();
    }

    public async handle(event: AccountOpenedEvent): Promise<void>
    {
        this.entries.stage(this.entries.make({ note: `opened ${event.accountId} for ${event.owner}` }));
        await this.commit();
    }
}
