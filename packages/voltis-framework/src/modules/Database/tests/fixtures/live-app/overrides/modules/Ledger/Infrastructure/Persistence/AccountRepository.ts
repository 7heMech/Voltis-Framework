// Composed over `live-app` as `modules/Ledger/Infrastructure/Persistence/AccountRepository.ts`.
import type { InferInsert, InferRow } from "@voltis/modules/Database/main";

import { AggregateRepository } from "../../../../shared/Infrastructure/Persistence/AggregateRepository";
import type { AccountRepositoryInterface } from "../../Application/Contracts/AccountRepositoryInterface";
import { Account } from "../../Domain/Entities/Account";
import { accounts } from "./Schema/AccountsTable";

// The ledger's accounts as aggregate roots.
export class AccountRepository extends AggregateRepository<typeof accounts, Account> implements AccountRepositoryInterface
{
    protected readonly table = accounts;

    protected toDomain(row: InferRow<typeof accounts>): Account
    {
        return Account.reconstitute(row.id, row.owner);
    }

    protected toRow(account: Account): InferInsert<typeof accounts>
    {
        return { owner: account.getOwner() };
    }
}
