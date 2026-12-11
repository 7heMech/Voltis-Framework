import { RequestScopeEndedError } from "#voltis/modules/Container/RequestScope/Errors/RequestScopeEndedError";
import { RequestScope } from "#voltis/modules/Container/RequestScope/RequestScope";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { DatabaseManager } from "#voltis/modules/Database/DatabaseManager";
import { MailInTransactionError } from "#voltis/modules/Mail/Errors/MailInTransactionError";

/**
 * Decides whether a mail may be sent now, or queued, before any of it is
 * built. A refusal here is made first, so a mail that is refused runs
 * none of its own code, and leaves no event and no history row behind
 * it.
 */
export class MailSendGuard
{
    public static readonly displayName: string = "MailSendGuard";

    public constructor(private readonly serviceContainer: ServiceContainer) {}

    /**
     * Refuses a send, a queueing or a preview from work that outlived
     * its request: nothing awaits it, and what the mail class would be
     * built from has gone. `action` names which in the refusal.
     */
    public requireLiveScope(mailLabel: string, action: "send" | "queueing" | "preview"): void
    {
        const frame = RequestScope.currentFrame();

        if (frame !== null && frame.requestScopedInstanceStore.isDisposed)
        {
            // The label starts a sentence elsewhere, so it begins with a
            // capital, which the middle of this one does not take.
            const labelInSentence = `${mailLabel.charAt(0).toLowerCase()}${mailLabel.slice(1)}`;

            throw new RequestScopeEndedError({ serviceLabel: `The ${action} of ${labelInSentence}`, access: "call" });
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
