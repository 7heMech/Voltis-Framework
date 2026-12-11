// Composed over `live-app` as `modules/Ledger/LedgerModule.ts`.
import { Router } from "#voltis/modules/Http/main";
import type { EventRegistrar } from "#voltis/modules/Events/main";
import { Module } from "#voltis/modules/System/ModuleRegistry/Module";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";

import { AccountOpenedEvent } from "./Application/Events/AccountOpenedEvent";
import { LedgerPublisher } from "./Application/Events/LedgerPublisher";
import { LedgerWitness } from "./Application/Listeners/LedgerWitness";
import { DeliveryLog } from "./Application/Services/DeliveryLog";
import { AccountOpened } from "./Domain/Events/AccountOpened";
import { LedgerServiceProvider } from "./Infrastructure/Providers/LedgerServiceProvider";
import { registerLedgerRoutes } from "./Interface/Routes/ledger.routes";

// The module the events' assembled cases compose into the live app: an
// aggregate whose commits release its domain events, a witness that hears
// them and the events its commits declare, and publications in both forms
// for the Audit module to listen to.
export class LedgerModule extends Module
{
    public register(container: ServiceContainer): void
    {
        this.registerServiceProviders(container, [LedgerServiceProvider]);

        container.singleton(DeliveryLog, DeliveryLog);
    }

    public override events(events: EventRegistrar): void
    {
        events.subscribe(LedgerWitness);
        events.publish(AccountOpened, AccountOpenedEvent);
        events.publish(LedgerPublisher);
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        await this.bootServiceProviders(container);

        const router = await container.resolve(Router);
        registerLedgerRoutes(router);
    }
}
