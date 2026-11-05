// Composed over `live-app` as `modules/Ledger/Application/Services/AccountBook.ts`.
import { Service } from "../../../../shared/Application/Services/Service";
import { Account } from "../../Domain/Entities/Account";
import type { AccountRepositoryInterface } from "../Contracts/AccountRepositoryInterface";
import type { LedgerProbeInterface } from "../Contracts/LedgerProbeInterface";
import { StatementIssuedEvent } from "../Events/StatementIssuedEvent";
import { DemandedRollbackException } from "../Exceptions/DemandedRollbackException";
import { DeliveryLog } from "./DeliveryLog";

// The ledger's changes, one method per shape a commit takes, each handing
// back what the assembled cases read beside the deliveries.
export class AccountBook extends Service
{
    public constructor(
        private readonly accounts: AccountRepositoryInterface,
        private readonly deliveries: DeliveryLog,
        private readonly probe: LedgerProbeInterface,
    )
    {
        super();
    }

    // A commit that is one statement.
    public async open(owner: string): Promise<number>
    {
        const account = Account.create(owner);

        this.accounts.stage(account);
        await this.commit();

        return account.getId();
    }

    // A commit of two statements, in a transaction of its own.
    public async openPair(firstOwner: string, secondOwner: string): Promise<void>
    {
        this.accounts.stage(Account.create(firstOwner));
        this.accounts.stage(Account.create(secondOwner));
        await this.commit();
    }

    // A commit declaring an event, whose function reads the id the INSERT
    // returned.
    public async openWithStatement(owner: string): Promise<number>
    {
        const account = Account.create(owner);

        this.accounts.stage(account);
        await this.commit({ events: () => [new StatementIssuedEvent(account.getId(), owner)] });

        return account.getId();
    }

    // A flush inside a transaction, reporting what had reached a listener,
    // and another connection, before its COMMIT.
    public async openInTransaction(owner: string): Promise<{ readonly id: number; readonly heardBeforeCommit: number; readonly visibleBeforeCommit: number }>
    {
        return await this.transactional(async () =>
        {
            const account = Account.create(owner);

            this.accounts.stage(account);
            await this.commit();

            return {
                id: account.getId(),
                heardBeforeCommit: this.deliveries.all().length,
                visibleBeforeCommit: await this.probe.visibleRowCount(owner),
            };
        });
    }

    // A transaction declaring an event, whose function receives what its
    // work returned.
    public async openWithTransactionStatement(owner: string): Promise<number>
    {
        return await this.transactional(async () =>
        {
            const account = Account.create(owner);

            this.accounts.stage(account);
            await this.commit();

            return account.getId();
        }, { events: (accountId) => [new StatementIssuedEvent(accountId, owner)] });
    }

    // A transaction that flushes the account and rolls back, then a commit
    // of the same account, whose domain event the rollback put back.
    public async openAfterRollback(owner: string): Promise<{ readonly id: number; readonly heardAfterRollback: number }>
    {
        const account = Account.create(owner);

        await this.rollingBackOnDemand(async () =>
        {
            await this.transactional(async () =>
            {
                this.accounts.stage(account);
                await this.commit();

                throw new DemandedRollbackException();
            });
        });

        const heardAfterRollback = this.deliveries.all().length;

        this.accounts.stage(account);
        await this.commit();

        return { id: account.getId(), heardAfterRollback: heardAfterRollback };
    }

    // A transaction the server fails with a serialization failure on its
    // first attempt, and the same account flushed again by the retry.
    public async openRetried(owner: string): Promise<{ readonly id: number; readonly attempts: number }>
    {
        const account = Account.create(owner);
        let attempts = 0;

        await this.transactional(async () =>
        {
            attempts += 1;
            this.accounts.stage(account);
            await this.commit();

            if (attempts === 1)
            {
                await this.probe.failWithSerializationFailure();
            }
        }, { retries: 1 });

        return { id: account.getId(), attempts: attempts };
    }

    // A flush that stands beside a nested transaction whose own flush its
    // savepoint's rollback undoes.
    public async openBesideFailedSavepoint(keptOwner: string, lostOwner: string): Promise<void>
    {
        await this.transactional(async () =>
        {
            this.accounts.stage(Account.create(keptOwner));
            await this.commit();

            await this.rollingBackOnDemand(async () =>
            {
                await this.transactional(async () =>
                {
                    this.accounts.stage(Account.create(lostOwner));
                    await this.commit();

                    throw new DemandedRollbackException();
                });
            });
        });
    }

    // A flush whose connection the server ends before the COMMIT.
    public async openThenLoseConnection(owner: string): Promise<void>
    {
        await this.transactional(async () =>
        {
            this.accounts.stage(Account.create(owner));
            await this.commit();
            await this.probe.terminateOwnConnection();
        });
    }

    // A commit that is an UPDATE.
    public async rename(accountId: number, owner: string): Promise<void>
    {
        const account = await this.accounts.findOrFail(accountId);

        account.rename(owner);
        this.accounts.stage(account);
        await this.commit();
    }

    private async rollingBackOnDemand(work: () => Promise<void>): Promise<void>
    {
        try
        {
            await work();
        }
        catch (workFailure)
        {
            if (workFailure instanceof DemandedRollbackException === false)
            {
                throw workFailure;
            }
        }
    }
}
