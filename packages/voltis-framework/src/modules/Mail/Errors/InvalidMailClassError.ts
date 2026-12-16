import { InvalidMailClassReason } from "#voltis/modules/Mail/Enums/InvalidMailClassReason";
import { MailError } from "#voltis/modules/Mail/Errors/MailError";

/**
 * Thrown when what was handed to `send()` or `queue()` as a mail class
 * cannot be built and sent as one, and in a queue worker when the class
 * a queued mail names can no longer be found. `reason` says why, and the
 * message says what to change.
 */
export class InvalidMailClassError extends MailError
{
    public static override readonly displayName: string = "InvalidMailClassError";

    public override readonly code = "mail-invalid-class" as const;

    public readonly className: string;

    public readonly reason: InvalidMailClassReason;

    public constructor(className: string, reason: InvalidMailClassReason, options?: { cause?: unknown })
    {
        super(InvalidMailClassError.describe(className, reason), options);
        this.name = "InvalidMailClassError";
        this.className = className;
        this.reason = reason;
    }

    private static describe(className: string, reason: InvalidMailClassReason): string
    {
        if (reason === InvalidMailClassReason.Instance)
        {
            return `A mail was handed over already built ('${className}'). The framework builds a mail class itself, ` +
                "so that it can be given its dependencies: pass the class and its props, as in send(WelcomeMail, { name }).";
        }
        else if (reason === InvalidMailClassReason.NotAMailClass)
        {
            return `'${className}' is not a mail class. send() and queue() take a class that extends MailMessage, with ` +
                "its props, or an object describing an inline mail, such as { subject, text }.";
        }
        else if (reason === InvalidMailClassReason.NotTransient)
        {
            return `The mail class '${className}' is bound as a singleton or request-scoped. A mail is built afresh for ` +
                "each send, since each instance holds one mail's props: remove the binding, or bind it as transient.";
        }
        else if (reason === InvalidMailClassReason.Unexported)
        {
            return `The mail class '${className}' is not exported from its file, so a built app could not find it. ` +
                "Export it by name.";
        }
        else if (reason === InvalidMailClassReason.NoLongerFound)
        {
            return `A queued mail names the mail class '${className}', which this application no longer has where the ` +
                "mail was queued from. The class was moved, renamed or removed after the mail was queued, or this " +
                "worker runs older code than the process that queued it. The mail is not sent: queue it again.";
        }
        else if (reason === InvalidMailClassReason.Ambiguous)
        {
            return `More than one class named '${className}' was found, and a mail class must be found by its own ` +
                "place. Give one of them another name.";
        }

        return `The mail class '${className}' is declared outside the folders the app's classes are read from. ` +
            "Declare it in a file of its own under modules/ or shared/, exported by name.";
    }
}
