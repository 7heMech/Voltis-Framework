// Composed over `live-app` as `modules/Audit/AuditModule.ts`.
import type { EventRegistrar } from "#voltis/modules/Events/main";
import { Module } from "#voltis/modules/System/ModuleRegistry/Module";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";

import { AccountOpenedEvent } from "../Ledger/Application/Events/AccountOpenedEvent";
import { AccountRenamedEvent } from "../Ledger/Application/Events/AccountRenamedEvent";
import { RecordAccountOpening } from "./Application/Listeners/RecordAccountOpening";
import { RecordAccountRenaming } from "./Application/Listeners/RecordAccountRenaming";

// A second module, reacting to the Ledger module's application events and
// never to its domain events.
export class AuditModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // Nothing to bind: the listeners and the repository are concrete
        // classes the container builds from their constructors.
    }

    public override events(events: EventRegistrar): void
    {
        events.listen(AccountOpenedEvent, RecordAccountOpening);
        events.listen(AccountRenamedEvent, RecordAccountRenaming);
    }
}
