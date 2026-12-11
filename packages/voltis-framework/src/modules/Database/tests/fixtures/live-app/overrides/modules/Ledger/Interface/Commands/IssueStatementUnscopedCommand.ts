// Composed over `live-app` as `modules/Ledger/Interface/Commands/IssueStatementUnscopedCommand.ts`.
import { Command, defineSignature, Input } from "#voltis/modules/Console/main";
import { db } from "#voltis/modules/Database/main";

import { StatementIssuedEvent } from "../../Application/Events/StatementIssuedEvent";
import { DemandedRollbackException } from "../../Application/Exceptions/DemandedRollbackException";

// A script's transaction, with no request scope: it declares
// runsInRequestScope = false, so it writes through the query layer, and
// its commit() writes nothing and holds the event declared on it for the
// transaction's COMMIT.
export class IssueStatementUnscopedCommand extends Command
{
    public static readonly signature = defineSignature("ledger:issue-unscoped")
        .argument("owner", { description: "The owner of the account to write" })
        .flag("fail", { description: "Roll the transaction back after the commit" });

    public static readonly description = "Write an account and declare a statement outside any request scope.";

    public static override readonly runsInRequestScope: boolean = false;

    public async handle(input: Input<typeof IssueStatementUnscopedCommand.signature>): Promise<number>
    {
        const owner = input.argument("owner");

        await this.transactional(async () =>
        {
            await db().insert("insert into voltis_live_events_accounts (owner) values (:owner)", { owner: owner });
            await this.commit({ events: [new StatementIssuedEvent(0, owner)] });

            if (input.option("fail"))
            {
                throw new DemandedRollbackException();
            }
        });

        return Command.SUCCESS;
    }
}
