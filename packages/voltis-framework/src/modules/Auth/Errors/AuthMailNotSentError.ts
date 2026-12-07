import { AuthMailKind } from "@voltis/modules/Auth/Enums/AuthMailKind";
import { AuthError } from "@voltis/modules/Auth/Errors/AuthError";
import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";

/**
 * Thrown by the auth mail sender when the email it made a link or code
 * for could not be sent: the mail server could not be reached or
 * refused the mail, or the app's mail class could not be built or
 * rendered. What was made for the email is taken back before this is
 * thrown, so it does not count towards the wait before the person can
 * ask again: a link is deleted, and a verification code or a change of
 * address is kept with no code, read as `send-failed`, so that a page
 * can say the code could not be sent.
 *
 * Where it is thrown depends on what sends the email:
 *
 * - a queue worker's job fails with it, and the failed jobs table
 *   records it;
 * - a call that sends the email inside itself never throws it on:
 *   `EmailVerification.send()`, `Passwords.sendFirstPasswordLink()`,
 *   `context.auth.requestEmailChange()` and
 *   `context.auth.resendEmailChangeCode()` answer `send-failed`, and
 *   `Passwords.sendResetLink()` and `MagicLinks.send()` answer as they
 *   do for every address. A notice of a changed address that could not
 *   be sent is logged, and the change stands.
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
        super(`The ${mailKind} email could not be sent, ${AuthMailNotSentError.whatWasUndone(mailKind)}: ${ThrownValueDescriber.messageOf(sendFailure)}`, {
            cause: sendFailure,
        });
        this.name = "AuthMailNotSentError";
        this.mailKind = mailKind;
    }

    /** What the sender undid because the email was not sent, said for the server's log. */
    private static whatWasUndone(mailKind: AuthMailKind): string
    {
        switch (mailKind)
        {
            case AuthMailKind.EmailChangeCode:
                return "so the change of email address it was for is kept as one whose code could not be sent, which the " +
                    "user's account page can show, and the user can have the code sent again at once";
            case AuthMailKind.EmailVerification:
                return "so the verification code it was for is kept as one that could not be sent, which the app's " +
                    "verify page can show, and the user can have a code sent again at once";
            case AuthMailKind.EmailChangeNotice:
                return "so the address the account had before was not told of the change, which stands all the same";
            default:
                return "so the link made for it was deleted";
        }
    }
}
