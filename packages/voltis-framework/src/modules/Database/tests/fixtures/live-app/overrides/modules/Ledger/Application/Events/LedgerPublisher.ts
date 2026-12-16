// Composed over `live-app` as `modules/Ledger/Application/Events/LedgerPublisher.ts`.
import type { PublicationRegistrar } from "#voltis/modules/Events/main";

import { Publisher } from "../../../../shared/Application/Events/Publisher";
import { AccountRenamed } from "../../Domain/Events/AccountRenamed";
import { AccountRenamedEvent } from "./AccountRenamedEvent";

// A publication declared on a publisher, beside the one LedgerModule
// declares inline, so the assembled cases reach both forms.
export class LedgerPublisher extends Publisher
{
    public static publish(events: PublicationRegistrar): void
    {
        events.publish(AccountRenamed, AccountRenamedEvent);
    }
}
