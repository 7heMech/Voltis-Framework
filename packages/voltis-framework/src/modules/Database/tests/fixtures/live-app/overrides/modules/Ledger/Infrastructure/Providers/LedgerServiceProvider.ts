// Composed over `live-app` as `modules/Ledger/Infrastructure/Providers/LedgerServiceProvider.ts`.
import { ServiceProvider } from "#voltis/modules/System/main";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";

import { AccountRepository } from "../Persistence/AccountRepository";
import { PostgresLedgerProbe } from "../Services/PostgresLedgerProbe";

// The module's composition root: binds its Application contracts to the
// classes that implement them.
export class LedgerServiceProvider extends ServiceProvider
{
    public register(container: ServiceContainer): void
    {
        container.bind("AccountRepositoryInterface", AccountRepository);
        container.bind("LedgerProbeInterface", PostgresLedgerProbe);
    }

    public override boot(_container: ServiceContainer): void
    {
        // Nothing to set up once every module has registered.
    }
}
