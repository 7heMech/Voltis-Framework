import { InvalidMailAddressError } from "#voltis/modules/Mail/Errors/InvalidMailAddressError";
import { MailAddressRules } from "#voltis/modules/Mail/Composition/MailAddressRules";

/**
 * Judges an email address, for every entry point of the Auth module
 * that takes one. An address it accepts is ASCII text of at most 254
 * bytes that the mail module's own address rule accepts, so every
 * address a user is stored with is one a mail can be sent to.
 *
 * White space around the address is removed, which is the one change
 * made to it. Its letter case is kept: the `email` column compares
 * without regard to case, so no address is ever rewritten to find it.
 */
export class EmailAddressRule
{
    public static readonly displayName: string = "EmailAddressRule";

    /**
     * Printable ASCII, the space included, so that a space inside an
     * address reaches the mail module's rule and is refused there.
     */
    private static readonly ASCII_TEXT_PATTERN: RegExp = /^[\x20-\x7E]+$/u;

    /**
     * The address, trimmed, when it is one a user can have. `null` for
     * anything else: a value that is not text, text that is not ASCII,
     * or an address a mail server would not take.
     */
    public static normalise(candidate: unknown): string | null
    {
        if (typeof candidate !== "string")
        {
            return null;
        }

        const trimmedAddress = candidate.trim();

        if (EmailAddressRule.ASCII_TEXT_PATTERN.test(trimmedAddress) === false
            || Buffer.byteLength(trimmedAddress, "utf8") > MailAddressRules.MAXIMUM_ADDRESS_BYTES)
        {
            return null;
        }

        try
        {
            return MailAddressRules.normalise(trimmedAddress, "email").address;
        }
        catch (refusal)
        {
            // The mail module's refusal is the answer: this is not an
            // address. Anything else it throws is a fault, and goes on.
            if (refusal instanceof InvalidMailAddressError)
            {
                return null;
            }

            throw refusal;
        }
    }
}
