import { AuthLinkAddress } from "@voltis/modules/Auth/Internal/AuthLinkAddress";
import type { OutgoingMail } from "@voltis/modules/Mail/Types/OutgoingMail";
import type { ReceivedMail } from "@voltis/modules/Testing/Internal/Mail/LocalSmtpServer";

/** What one auth email carried, read back out of its text body. */
export type ReadAuthMail = {
    /** The one address the email was sent to. */
    readonly to: string;

    /** The kind of auth email, as its body names it (`password-reset`, `email-verification`, …). */
    readonly kind: string;

    /** The link it carried, or `null` for an email that carries none. */
    readonly link: string | null;

    /** The token its link carried, or `null` for a link with none, such as the verification email's. */
    readonly token: string | null;

    /** The code it carried, or `null` for an email that carries none. */
    readonly code: string | null;

    /** The new address a notice of a changed address names, or `null` for every other email. */
    readonly newEmail: string | null;

    /** When its link or code stops working, in milliseconds since the epoch, or `null` for an email with neither. */
    readonly expiresAtMs: number | null;
};

/**
 * Reads the link, the token, the code or the new address an auth email
 * carried, out of an email sent with one of the fixture apps' auth mail
 * classes, whose text body holds each value on a line of its own
 * (`KIND:password-reset`, `LINK:https://…`). It reads a mail an
 * in-memory driver was handed, and a mail the local SMTP server received,
 * the same way, so the default suite and the live tier read mail alike.
 */
export class AuthMailReading
{
    public static readonly displayName: string = "AuthMailReading";

    /** What `mail`, a mail an in-memory driver was handed, carried. Fails loud when it is not an auth email of a fixture app's. */
    public static ofSent(mail: OutgoingMail): ReadAuthMail
    {
        const [recipient] = mail.to;

        if (recipient === undefined || mail.to.length !== 1)
        {
            throw new Error(`An auth email is sent to one address, and this one was sent to ${String(mail.to.length)}.`);
        }

        return AuthMailReading.fromBody(recipient.address, mail.text);
    }

    /** What `mail`, a mail the local SMTP server received, carried. Fails loud as `ofSent()` does. */
    public static ofReceived(mail: ReceivedMail): ReadAuthMail
    {
        const [recipient] = mail.envelopeRecipients;

        if (recipient === undefined || mail.envelopeRecipients.length !== 1)
        {
            throw new Error(`An auth email is sent to one address, and this one was sent to ${String(mail.envelopeRecipients.length)}.`);
        }

        return AuthMailReading.fromBody(recipient, typeof mail.parsed.text === "string" ? mail.parsed.text : null);
    }

    /** The last of `mails` sent to `address`, read. Fails loud when none was. */
    public static lastSentTo(mails: readonly OutgoingMail[], address: string): ReadAuthMail
    {
        const sentToAddress = mails.filter((mail) => mail.to.some((recipient) => recipient.address === address));
        const lastMail = sentToAddress.at(-1);

        if (lastMail === undefined)
        {
            throw new Error(`No mail was sent to ${address}. ${String(mails.length)} mail(s) were sent in all.`);
        }

        return AuthMailReading.ofSent(lastMail);
    }

    private static fromBody(to: string, body: string | null): ReadAuthMail
    {
        if (body === null)
        {
            throw new Error(`The mail to ${to} has no text body, so it was not sent with a fixture app's auth mail class.`);
        }

        const lines = new Map<string, string>();

        for (const line of body.split("\n"))
        {
            const separatorIndex = line.indexOf(":");

            if (separatorIndex > 0)
            {
                lines.set(line.slice(0, separatorIndex).trim(), line.slice(separatorIndex + 1).trim());
            }
        }

        const kind = lines.get("KIND");

        if (kind === undefined)
        {
            throw new Error(`The mail to ${to} has no KIND line, so it was not sent with a fixture app's auth mail class.`);
        }

        const link = lines.get("LINK") ?? null;
        const expiresAt = lines.get("EXPIRES-AT-MS");

        return {
            to: to,
            kind: kind,
            link: link,
            token: link === null ? null : new URL(link).searchParams.get(AuthLinkAddress.TOKEN_PARAMETER),
            code: lines.get("CODE") ?? null,
            newEmail: lines.get("NEW-EMAIL") ?? null,
            expiresAtMs: expiresAt === undefined ? null : Number(expiresAt),
        };
    }
}
