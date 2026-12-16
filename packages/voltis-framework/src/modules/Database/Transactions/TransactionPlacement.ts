import { RequestScope } from "#voltis/modules/Container/RequestScope/RequestScope";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { TransactionSettledError } from "#voltis/modules/Database/Errors/TransactionSettledError";
import { DatabaseRequestState } from "#voltis/modules/Database/Internal/DatabaseRequestState";
import { TransactionScope } from "#voltis/modules/Database/Transactions/TransactionScope";
import type { TransactionSession } from "#voltis/modules/Database/Transactions/TransactionSession";
import type { TransactionHook } from "#voltis/modules/Database/Types/TransactionHook";
import type { TransactionPlacedWork } from "#voltis/modules/Database/Types/TransactionPlacedWork";
import type { TransactionPlacementOutcome } from "#voltis/modules/Database/Types/TransactionPlacementOutcome";

/**
 * Says where work that must stand or fall with the transactions around it
 * can go right now: the seam for other modules, so that none of them reads
 * `TransactionScope`, a session or the request state itself. It is reached
 * through `DatabaseManager.transactionPlacementFor()`. A queue push places
 * its work by it. The session store and a mail's `send()` ask it only
 * whether a transaction is open, and refuse when one is. The Auth module
 * asks it where a user's insert or delete can go, and holds the event and
 * the session revocation that follow the write for the COMMIT.
 *
 * It joins only when the connection asked about holds the ONLY live
 * transaction. Anything else waits for the innermost COMMIT, and the work
 * asks again from there, so it can never outlive a transaction around it. A
 * read-only transaction or an open stream cannot take the write, so it waits
 * too. A write that joins can still have work that must wait for the
 * COMMIT, and the `joinable` answer queues it on that same transaction.
 *
 * Work a settled transaction left running is answered `settled`, whatever it
 * has done since: inside a transaction it opened itself, its work would
 * otherwise stand with that one even after the settled one rolled back, or
 * wait for its COMMIT only to find the settled one around it there.
 *
 * Handles are tracked per request, so outside any request scope an open
 * handle cannot be seen.
 */
export class TransactionPlacement
{
    public static readonly displayName: string = "TransactionPlacement";

    /**
     * `connectionName` is the connection the work can write through, or
     * `null` when it can join no transaction.
     */
    public static async resolve(
        container: ServiceContainer,
        connectionName: string | null
    ): Promise<TransactionPlacementOutcome>
    {
        // The scan awaits, so everything it must not race is read after it.
        if (await TransactionPlacement.hasOpenManualHandleInRequest(container))
        {
            return { outcome: "manual-handle-open" };
        }

        const settledSession = TransactionScope.settledSessionLeftRunningBy();

        if (settledSession !== null && settledSession.settledOutcome !== null)
        {
            return {
                outcome: "settled",
                connectionName: settledSession.connectionName,
                settledOutcome: settledSession.settledOutcome,
            };
        }

        const innermostSession = TransactionScope.innermostSession();

        if (innermostSession === null)
        {
            return { outcome: "none" };
        }

        const queueHook = function(hook: TransactionHook, heldWork: TransactionPlacedWork): void
        {
            TransactionPlacement.queueHookOn(innermostSession, hook, heldWork);
        };

        if (TransactionPlacement.canJoin(innermostSession, connectionName))
        {
            return { outcome: "joinable", queueHook: queueHook };
        }

        return { outcome: "after-commit", queueHook: queueHook };
    }

    private static canJoin(innermostSession: TransactionSession, connectionName: string | null): boolean
    {
        if (innermostSession.connectionName !== connectionName
            || innermostSession.beginModes.readOnly
            || innermostSession.hasOpenStream)
        {
            return false;
        }

        // No session around the call has settled, or it would have been
        // answered settled, so every one the map holds is live.
        return TransactionScope.currentMap().size === 1;
    }

    private static queueHookOn(session: TransactionSession, hook: TransactionHook, heldWork: TransactionPlacedWork): void
    {
        if (session.settledOutcome !== null)
        {
            throw new TransactionSettledError(session.connectionName, session.settledOutcome, heldWork);
        }

        if (heldWork === "queue push")
        {
            session.queuePushAfterCommit(hook);
        }
        else
        {
            session.queueHeldWorkAfterCommit(hook);
        }
    }

    private static async hasOpenManualHandleInRequest(container: ServiceContainer): Promise<boolean>
    {
        for (const frame of RequestScope.liveFrameChain())
        {
            const requestState = await container.resolve(DatabaseRequestState, frame.requestScopedInstanceStore);

            if (requestState.hasOpenManualTransaction())
            {
                return true;
            }
        }

        return false;
    }
}
