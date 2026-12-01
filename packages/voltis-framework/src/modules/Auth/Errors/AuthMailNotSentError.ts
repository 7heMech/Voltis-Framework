import type { AuthMailKind } from "@voltis/modules/Auth/Enums/AuthMailKind";
import { AuthError } from "@voltis/modules/Auth/Errors/AuthError";
import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";

/**
 * Thrown by the auth mail sender when the email it made a link or code
 * for could not be sent: the mail server could not be reached or
 * refused the mail, or the app's mail class could not be built or
 * rendered. The link or code is deleted before this is thrown, so the
 * gap between two emails does not hold back the person's next request.
 *
 * Where it is thrown depends on what sends the email:
 *
 * - a queue worker's job fails with it, and the failed jobs table
 *   records it;
 * - a call that sends the email inside itself never throws it on:
 *   `EmailVerification.send()` and `Passwords.sendFirstPasswordLink()`
 *   answer `send-failed`, and `Passwords.sendResetLink()` and
 *   `MagicLinks.send()` answer as they do for every address.
 *
 * `cause` is what the mailer threw, and the message ends with the
 * cause's own message. Nothing here holds the link, its token or the
 * code.
 */
export class AuthMailNotSentError extends AuthError
{
    public static override readonly displayName: string = "AuthMailNotSentError";

    public override readonly code = "auth-mail-not-sent" as const;

    /** Which auth email could not be sent. */
    public readonly mailKind: AuthMailKind;

    public constructor(mailKind: AuthMailKind, sendFailure: unknown)
    {
        super(
            `The ${mailKind} email could not be sent, so the link or code made for it was deleted: ` +
            ThrownValueDescriber.messageOf(sendFailure),
            { cause: sendFailure }
        );
        this.name = "AuthMailNotSentError";
        this.mailKind = mailKind;
    }
}
