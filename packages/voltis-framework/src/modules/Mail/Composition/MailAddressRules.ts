import { MailTextRules } from "@voltis/modules/Mail/Composition/MailTextRules";
import { InvalidMailAddressError } from "@voltis/modules/Mail/Errors/InvalidMailAddressError";
import type { MailAddress } from "@voltis/modules/Mail/Types/MailAddress";
import { StringPatterns } from "@voltis/modules/Validation/Internal/StringPatterns";

/**
 * Turns what application code gives as an address into one the Mail
 * module can send to or from, refusing anything that is not one.
 *
 * The shape is the Validation module's basic email pattern, so the two
 * modules never disagree about what an address is. That pattern is ASCII
 * only, so an address with a non-ASCII character is refused: sending to
 * one needs an extension of SMTP that not every mail server speaks.
 */
export class MailAddressRules
{
    public static readonly displayName: string = "MailAddressRules";

    /** The longest address a mail server takes, in bytes. */
    public static readonly MAXIMUM_ADDRESS_BYTES: number = 254;

    /**
     * One address, checked. `field` says where it was given, such as
     * `to`, for the error. White space around the address is removed, and
     * the name is made safe for a header, or `null` when it is empty.
     */
    public static normalise(addressInput: unknown, field: string): MailAddress
    {
        if (typeof addressInput === "string")
        {
            return { address: MailAddressRules.requireAddress(addressInput, addressInput, field), name: null };
        }

        if (typeof addressInput !== "object" || addressInput === null || Array.isArray(addressInput))
        {
            throw new InvalidMailAddressError(
                field,
                addressInput,
                "an address is text, or an object with an address and a name, as in { address, name }."
            );
        }

        const address: unknown = Object.hasOwn(addressInput, "address") ? Reflect.get(addressInput, "address") : undefined;
        const name: unknown = Object.hasOwn(addressInput, "name") ? Reflect.get(addressInput, "name") : undefined;

        return {
            address: MailAddressRules.requireAddress(address, addressInput, field),
            name: MailAddressRules.normaliseName(name, addressInput, field),
        };
    }

    /** One address or several, each checked, in the order given. */
    public static normaliseMany(recipients: unknown, field: string): readonly MailAddress[]
    {
        if (Array.isArray(recipients))
        {
            return recipients.map((recipient: unknown) => MailAddressRules.normalise(recipient, field));
        }

        return [MailAddressRules.normalise(recipients, field)];
    }

    /**
     * A checked address written out as a mail client shows it, with the
     * name first and the address in angle brackets, as in
     * `Ada Lovelace <ada@example.com>`. An address with no name is
     * written as the address alone. The log mailer and the mail history
     * write a sender and recipients this way.
     */
    public static formatForDisplay(mailAddress: MailAddress): string
    {
        return mailAddress.name === null ? mailAddress.address : `${mailAddress.name} <${mailAddress.address}>`;
    }

    /**
     * The domain of a checked address: everything after its last "@",
     * as in `example.com` for `ada@example.com`.
     */
    public static domainOf(address: string): string
    {
        return address.slice(address.lastIndexOf("@") + 1);
    }

    private static requireAddress(address: unknown, addressInput: unknown, field: string): string
    {
        if (typeof address !== "string")
        {
            throw new InvalidMailAddressError(field, addressInput, "its address is not text.");
        }

        const trimmedAddress = address.trim();

        if (trimmedAddress === "")
        {
            throw new InvalidMailAddressError(field, addressInput, "it is empty.");
        }

        if (Buffer.byteLength(trimmedAddress, "utf8") > MailAddressRules.MAXIMUM_ADDRESS_BYTES)
        {
            throw new InvalidMailAddressError(
                field,
                addressInput,
                `it is longer than the ${MailAddressRules.MAXIMUM_ADDRESS_BYTES} bytes a mail server takes.`
            );
        }

        if (StringPatterns.basicEmail.test(trimmedAddress) === false)
        {
            throw new InvalidMailAddressError(
                field,
                addressInput,
                "it is not shaped like an email address (name@domain), or it holds a space, a line break or a character " +
                "outside ASCII, none of which an address sent to can hold."
            );
        }

        return trimmedAddress;
    }

    private static normaliseName(name: unknown, addressInput: unknown, field: string): string | null
    {
        if (name === undefined || name === null)
        {
            return null;
        }

        if (typeof name !== "string")
        {
            throw new InvalidMailAddressError(field, addressInput, "its name is not text.");
        }

        if (MailTextRules.isWellFormed(name) === false)
        {
            throw new InvalidMailAddressError(field, addressInput, "its name holds broken text (a lone surrogate).");
        }

        const normalisedName = MailTextRules.normaliseHeaderText(name);

        return normalisedName === "" ? null : normalisedName;
    }
}
