import { ErrorLogDetails } from "#voltis/modules/Logging/ErrorLogDetails";
import { MailError } from "#voltis/modules/Mail/Errors/MailError";

/**
 * Thrown when an address given to a mail is not one an email can be sent
 * to or from: not text, not shaped like an address, too long, or holding a
 * character an address cannot.
 *
 * The message names the field and the problem. It never repeats the
 * address, which is often a visitor's and may be the whole of an attack:
 * `invalidAddress` carries it for code that needs it.
 */
export class InvalidMailAddressError extends MailError
{
    public static override readonly displayName: string = "InvalidMailAddressError";

    public override readonly code = "mail-invalid-address" as const;

    /** Where the address was given, such as `to` or `mail.from.address`. */
    public readonly field: string;

    /** What was given. Not part of the message. */
    public readonly invalidAddress: unknown;

    public constructor(field: string, invalidAddress: unknown, problemDescription: string, options?: { cause?: unknown })
    {
        super(`The '${field}' address of a mail is not usable: ${problemDescription}`, options);
        this.name = "InvalidMailAddressError";
        this.field = field;
        this.invalidAddress = invalidAddress;

        // An address is personal data, which the message leaves out too.
        ErrorLogDetails.leaveOut(this, ["invalidAddress"]);
    }
}
