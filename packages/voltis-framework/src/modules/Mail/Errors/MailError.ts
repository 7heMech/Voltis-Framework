/**
 * The base for the Mail module's errors: something the mail system could
 * not do, such as read its config, build an email or hand one to a mail
 * server. They extend `Error`, not an exception family: each is a
 * mechanism failure, not a business rule.
 *
 * Abstract, with an abstract `code`, so every subclass commits to a stable
 * machine-readable identifier. Catch the whole family with
 * `{ exceptions: [MailError], handler }`.
 */
export abstract class MailError extends Error
{
    public static readonly displayName: string = "MailError";

    public abstract readonly code: string;

    public constructor(message: string, options?: { cause?: unknown })
    {
        super(message, options as ErrorOptions | undefined);
        this.name = "MailError";
    }
}
