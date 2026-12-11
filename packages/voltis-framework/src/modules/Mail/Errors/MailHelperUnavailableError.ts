import { MailError } from "#voltis/modules/Mail/Errors/MailError";

/**
 * Thrown when a helper of a mail class or a mail view is called where it
 * has nothing to read from: a link helper in an app with no HTTP module,
 * which is what knows the app's routes and address, or any helper outside
 * the building of a mail.
 */
export class MailHelperUnavailableError extends MailError
{
    public static override readonly displayName: string = "MailHelperUnavailableError";

    public override readonly code = "mail-helper-unavailable" as const;

    public readonly helperName: string;

    public constructor(helperName: string, reasonDescription: string, options?: { cause?: unknown })
    {
        super(`The mail helper '${helperName}()' cannot be used here: ${reasonDescription}`, options);
        this.name = "MailHelperUnavailableError";
        this.helperName = helperName;
    }
}
