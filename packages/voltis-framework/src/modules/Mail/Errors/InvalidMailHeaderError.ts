import { MailError } from "#voltis/modules/Mail/Errors/MailError";

/**
 * Thrown when a custom header a mail asks for cannot be written: a name
 * that is not letters, digits and hyphens, a name the framework writes
 * itself, or a value that is not text or holds a line break or control
 * character, which could start a second header.
 */
export class InvalidMailHeaderError extends MailError
{
    public static override readonly displayName: string = "InvalidMailHeaderError";

    public override readonly code = "mail-invalid-header" as const;

    public readonly headerName: string;

    public constructor(headerName: string, problemDescription: string, options?: { cause?: unknown })
    {
        super(`The header '${headerName}' of a mail cannot be written: ${problemDescription}`, options);
        this.name = "InvalidMailHeaderError";
        this.headerName = headerName;
    }
}
