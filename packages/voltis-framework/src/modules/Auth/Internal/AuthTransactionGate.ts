import { AuthTransactionRefusal } from "@voltis/modules/Auth/Enums/AuthTransactionRefusal";
import { AuthInTransactionError } from "@voltis/modules/Auth/Errors/AuthInTransactionError";
import type { AuthDatabaseSource } from "@voltis/modules/Auth/Internal/AuthDatabaseSource";
import type { UsersTableWrite } from "@voltis/modules/Auth/Types/UsersTableWrite";

/**
 * Judges a call to the Auth module against the database transactions
 * around it, before the call reads or changes anything. It asks the
 * Database module's `transactionPlacementFor()`, so it sees what that
 * module sees: a transaction on any connection, a `beginTransaction()`
 * handle open in the request, and work a settled transaction left
 * running.
 */
export class AuthTransactionGate
{
    public static readonly displayName: string = "AuthTransactionGate";

    public constructor(private readonly database: AuthDatabaseSource) {}

    /**
     * Refuses `call` when any transaction runs around it. It is for a
     * call whose effect a rollback would not undo, such as a change to
     * the request's session.
     */
    public async requireOutsideTransaction(call: string): Promise<void>
    {
        // `null`: the call may join no transaction, so anything but
        // `none` says a transaction runs around the calling code.
        const transactionsAroundCall = await this.database.transactionPlacementFor(null);

        switch (transactionsAroundCall.outcome)
        {
            case "none":
                return;
            case "settled":
                throw new AuthInTransactionError(call, AuthTransactionRefusal.LeftRunningBySettledTransaction);
            case "manual-handle-open":
                throw new AuthInTransactionError(call, AuthTransactionRefusal.ManualHandleOpen);
            case "joinable":
            case "after-commit":
                throw new AuthInTransactionError(call, AuthTransactionRefusal.InsideTransaction);
        }
    }

    /**
     * Refuses `call` when any transaction runs around it and its email
     * is sent inside the call, as it is with `auth.mail.queued` off. A
     * sent email cannot be taken back by a rollback.
     */
    public async requireOutsideTransactionForDirectMail(call: string): Promise<void>
    {
        const transactionsAroundCall = await this.database.transactionPlacementFor(null);

        switch (transactionsAroundCall.outcome)
        {
            case "none":
                return;
            case "settled":
                throw new AuthInTransactionError(call, AuthTransactionRefusal.LeftRunningBySettledTransaction);
            case "manual-handle-open":
                throw new AuthInTransactionError(call, AuthTransactionRefusal.ManualHandleOpen);
            case "joinable":
            case "after-commit":
                throw new AuthInTransactionError(call, AuthTransactionRefusal.DirectMailInsideTransaction);
        }
    }

    /**
     * Where a write to the users table goes. With no transaction open,
     * it is made now. Inside the one read-write transaction open on the
     * table's connection it joins that transaction, and what must
     * follow it waits for the COMMIT. Any other transaction refuses
     * `call`: the write could neither stand or fall with it nor safely
     * stand outside it.
     */
    public async placeUsersTableWrite(call: string, connectionName: string): Promise<UsersTableWrite>
    {
        const transactionsAroundCall = await this.database.transactionPlacementFor(connectionName);

        switch (transactionsAroundCall.outcome)
        {
            case "none":
                return {
                    joinsOpenTransaction: false,
                    runOnceWriteStands: async function(work: () => Promise<void>): Promise<void>
                    {
                        await work();
                    },
                };
            case "joinable":
                return {
                    joinsOpenTransaction: true,
                    runOnceWriteStands: async function(work: () => Promise<void>): Promise<void>
                    {
                        transactionsAroundCall.queueHook(work, "after-commit work");
                    },
                };
            case "after-commit":
                throw new AuthInTransactionError(call, AuthTransactionRefusal.TransactionCannotTakeWrite);
            case "settled":
                throw new AuthInTransactionError(call, AuthTransactionRefusal.LeftRunningBySettledTransaction);
            case "manual-handle-open":
                throw new AuthInTransactionError(call, AuthTransactionRefusal.ManualHandleOpen);
        }
    }
}
