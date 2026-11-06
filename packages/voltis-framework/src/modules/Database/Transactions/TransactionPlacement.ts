import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { TransactionSettledError } from "@voltis/modules/Database/Errors/TransactionSettledError";
import { DatabaseRequestState } from "@voltis/modules/Database/Internal/DatabaseRequestState";
import { TransactionScope } from "@voltis/modules/Database/Transactions/TransactionScope";
import type { TransactionSession } from "@voltis/modules/Database/Transactions/TransactionSession";
import type { TransactionHook } from "@voltis/modules/Database/Types/TransactionHook";
import type { TransactionPlacementOutcome } from "@voltis/modules/Database/Types/TransactionPlacementOutcome";

/**
 * Says where work that must stand or fall with the transactions around it
 * can go right now: the seam for other modules, so that none of them reads
 * `TransactionScope`, a session or the request state itself. A queue push is
 * the one user, reached through `DatabaseManager.transactionPlacementFor()`.
 *
 * It joins only when the connection asked about holds the ONLY live
 * transaction. Anything else waits for the innermost COMMIT, and the work
 * asks again from there, so it can never outlive a transaction around it. A
 * read-only transaction or an open stream cannot take the write, so it waits
 * too.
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

        const innermostSession = TransactionScope.innermostSession();

        if (innermostSession === null)
        {
            return { outcome: "none" };
        }

        if (innermostSession.settledOutcome !== null)
        {
            return {
                outcome: "settled",
                connectionName: innermostSession.connectionName,
                settledOutcome: innermostSession.settledOutcome,
            };
        }

        if (TransactionPlacement.canJoin(innermostSession, connectionName))
        {
            return { outcome: "joinable" };
        }

        return {
            outcome: "after-commit",
            queueHook: (hook: TransactionHook) => TransactionPlacement.queueHookOn(innermostSession, hook),
        };
    }

    private static canJoin(innermostSession: TransactionSession, connectionName: string | null): boolean
    {
        if (innermostSession.connectionName !== connectionName
            || innermostSession.beginModes.readOnly
            || innermostSession.hasOpenStream)
        {
            return false;
        }

        const liveSessions = [...TransactionScope.currentMap().values()].filter((session) => session.isSettled === false);

        return liveSessions.length === 1;
    }

    private static queueHookOn(session: TransactionSession, hook: TransactionHook): void
    {
        if (session.settledOutcome !== null)
        {
            throw new TransactionSettledError(session.connectionName, session.settledOutcome, "queue push");
        }

        session.queueAfterCommitHook(hook);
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
