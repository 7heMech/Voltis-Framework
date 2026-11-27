import { MailError } from "@voltis/modules/Mail/Errors/MailError";

/**
 * Thrown when `send()` is called while a database transaction is open
 * around the call.
 *
 * A mail that has been sent cannot be taken back. Sent from inside a
 * transaction, it would tell its reader about work that the transaction
 * may yet roll back. So a send always stands apart from a transaction:
 * queue the mail, which the transaction then decides the fate of, or send
 * it once the transaction has committed.
 *
 * `placement` is what the database reported about the transactions around
 * the call, and the message says what to do for that case.
 */
export class MailInTransactionError extends MailError
{
    public static override readonly displayName: string = "MailInTransactionError";

    public override readonly code = "mail-in-transaction" as const;

    public readonly mailName: string;

    public readonly placement: string;

    public constructor(mailName: string, placement: string, options?: { cause?: unknown })
    {
        super(MailInTransactionError.describe(mailName, placement), options);
        this.name = "MailInTransactionError";
        this.mailName = mailName;
        this.placement = placement;
    }

    private static describe(mailName: string, placement: string): string
    {
        const refusal = `${mailName} cannot be sent with send() here`;

        if (placement === "manual-handle-open")
        {
            return `${refusal}: a beginTransaction() handle is open in this request, and a mail that has been sent ` +
                "cannot be taken back if that transaction rolls back. Send it after the handle's commit, or from the " +
                "handle's afterCommit().";
        }
        else if (placement === "settled")
        {
            return `${refusal}: this code was started inside a transaction that has since ended, and was left running. ` +
                "Await the work inside its transaction, and send the mail once that transaction has committed.";
        }

        return `${refusal}: a database transaction is open around the call (the database reports '${placement}'), and ` +
            "a mail that has been sent cannot be taken back if the transaction rolls back. Use queue(), which sends " +
            "the mail only if the transaction commits, or send it from transactional()'s afterCommit option.";
    }
}
