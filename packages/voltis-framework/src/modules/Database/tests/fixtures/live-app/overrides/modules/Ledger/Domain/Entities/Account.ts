// Composed over `live-app` as `modules/Ledger/Domain/Entities/Account.ts`.
import { Identity } from "@voltis/modules/Domain/main";

import { AggregateRoot } from "../../../../shared/Domain/AggregateRoot";
import { AccountOpened } from "../Events/AccountOpened";
import { AccountRenamed } from "../Events/AccountRenamed";

// An account: an owner, whose id is the database's, pending until the
// commit that inserts it. Opening and renaming it record domain events.
export class Account extends AggregateRoot<number>
{
    private owner: string;

    private constructor(identity: Identity<number>, owner: string)
    {
        super(identity);
        this.owner = owner;
    }

    public static create(owner: string): Account
    {
        const account = new Account(Identity.pending(), owner);

        account.addDomainEvent(new AccountOpened(owner));

        return account;
    }

    public static reconstitute(id: number, owner: string): Account
    {
        return new Account(Identity.of(id), owner);
    }

    public getOwner(): string
    {
        return this.owner;
    }

    public rename(owner: string): void
    {
        this.owner = owner;
        this.addDomainEvent(new AccountRenamed(owner));
    }
}
