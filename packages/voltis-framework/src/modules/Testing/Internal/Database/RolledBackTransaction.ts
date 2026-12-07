import type { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import type { DatabaseTransaction } from "@voltis/modules/Database/Transactions/DatabaseTransaction";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";

/**
 * Runs a case's work inside a database transaction that is rolled back
 * once the work has finished, for the cases that show what a rollback
 * takes back with it: a job queued, a mail queued, a row written. Such
 * a case reads what the transaction's own session saw before the
 * rollback, and then what is left once it has gone, so the work's
 * answer is handed back from the rolled-back transaction.
 *
 * The transaction is rolled back by a failure thrown from its callback,
 * one made for each run, so a transaction that ended any other way, the
 * work's own failure or a failure of the COMMIT included, fails the
 * case naming what it ended with, rather than passing as a rollback.
 */
export class RolledBackTransaction
{
    public static readonly displayName: string = "RolledBackTransaction";

    /**
     * Runs `work` inside a transaction on the connection
     * `connectionName` of `database`, rolls the transaction back once
     * `work` has finished, and hands back what `work` returned.
     */
    public static async run<ResultType>(
        database: DatabaseManager,
        connectionName: string,
        work: (transaction: DatabaseTransaction) => Promise<ResultType>
    ): Promise<ResultType>
    {
        const rollbackRequest = new Error(`RolledBackTransaction rolls this transaction on '${connectionName}' back on purpose.`);
        const workResults: ResultType[] = [];

        const ending = await FailureCapture.rejection(async () => await database.connection(connectionName).transaction(async (transaction) =>
        {
            workResults.push(await work(transaction));

            throw rollbackRequest;
        }));

        if (ending !== rollbackRequest)
        {
            throw new Error(
                `The transaction on '${connectionName}' that RolledBackTransaction was to roll back ended with another failure.`,
                { cause: ending }
            );
        }

        return workResults[0] as ResultType;
    }
}
