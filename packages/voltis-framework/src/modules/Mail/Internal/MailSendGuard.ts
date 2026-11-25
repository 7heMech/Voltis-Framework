import { RequestScopeEndedError } from "@voltis/modules/Container/RequestScope/Errors/RequestScopeEndedError";
import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import { MailInTransactionError } from "@voltis/modules/Mail/Errors/MailInTransactionError";

/**
 * Decides whether a mail may be sent now, before any of it is built. A
 * refusal here is made first, so a mail that is refused runs none of its
 * own code, and leaves no event and no history row behind it.
 */
export class MailSendGuard
{
    public static readonly displayName: string = "MailSendGuard";

    public constructor(private readonly serviceContainer: ServiceContainer) {}

    /**
     * Refuses a send from work that outlived its request: nothing awaits
     * it, and what the mail class would be built from has gone.
     */
    public requireLiveScope(mailLabel: string): void
    {
        const frame = RequestScope.currentFrame();

        if (frame !== null && frame.requestScopedInstanceStore.isDisposed)
        {
            throw new RequestScopeEndedError({ serviceLabel: `The send of ${mailLabel}` });
        }
    }

    /**
     * Refuses a send made while a database transaction is open around the
     * call, as the session store refuses its writes: a mail that has been
     * sent cannot be taken back when the transaction rolls back.
     *
     * With no Database module in the kernel no transaction can exist. A
     * `beginTransaction()` handle opened outside any request scope cannot
     * be seen from here, so a send beside one is not refused.
     */
    public async requireNoTransaction(mailLabel: string): Promise<void>
    {
        if (this.serviceContainer.has(DatabaseManager) === false)
        {
            return;
        }

        const databaseManager = await this.serviceContainer.resolve(DatabaseManager);
        const placement = await databaseManager.transactionPlacementFor(null);

        if (placement.outcome !== "none")
        {
            throw new MailInTransactionError(mailLabel, placement.outcome);
        }
    }
}
