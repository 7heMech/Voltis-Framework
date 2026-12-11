import { AuthTransactionRefusal } from "#voltis/modules/Auth/Enums/AuthTransactionRefusal";
import { AuthInTransactionError } from "#voltis/modules/Auth/Errors/AuthInTransactionError";
import type { AuthDatabaseSource } from "#voltis/modules/Auth/Internal/AuthDatabaseSource";
import type { UsersTableWrite } from "#voltis/modules/Auth/Types/UsersTableWrite";
import { RequestScopeEndedError } from "#voltis/modules/Container/RequestScope/Errors/RequestScopeEndedError";
import { RequestScope } from "#voltis/modules/Container/RequestScope/RequestScope";

/**
 * Judges a call to the Auth module against the scope and the database
 * transactions around it, before the call reads or changes anything.
 *
 * - **Work that outlived its request is refused first,** with
 *   `RequestScopeEndedError`, as the mail, the queue and the event
 *   dispatcher refuse it: nothing awaits such work, so a write it made
 *   would stand with its event refused and heard by nobody, and a
 *   failure would reach no caller. Code in no scope at all, such as a
 *   script, is not refused.
 * - **Then the transactions,** through the Database module's
 *   `transactionPlacementFor()`, so it sees what that module sees: a
 *   transaction on any connection, a `beginTransaction()` handle open
 *   in the request, and work a settled transaction left running.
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
        this.requireLiveScope(call);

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
        this.requireLiveScope(call);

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
        this.requireLiveScope(call);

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

    /**
     * Refuses `call` from work that outlived its request: a scope whose
     * store has been disposed. Each method above runs it first; a call
     * that does not pass through one of them, such as an email handed
     * to the queue, runs it itself.
     */
    public requireLiveScope(call: string): void
    {
        const frame = RequestScope.currentFrame();

        if (frame !== null && frame.requestScopedInstanceStore.isDisposed)
        {
            throw new RequestScopeEndedError({ serviceLabel: call, access: "call" });
        }
    }
}
