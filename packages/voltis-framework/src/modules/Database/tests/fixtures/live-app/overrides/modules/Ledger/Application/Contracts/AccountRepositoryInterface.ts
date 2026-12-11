// Composed over `live-app` as `modules/Ledger/Application/Contracts/AccountRepositoryInterface.ts`.
import type { AggregateRepositoryContract } from "#voltis/modules/Application/main";

import type { Account } from "../../Domain/Entities/Account";

// The accounts the Application layer changes. AccountRepository implements
// it, and LedgerServiceProvider binds the two.
export interface AccountRepositoryInterface extends AggregateRepositoryContract<Account>
{
}
