import type { AuthMailKind } from "@voltis/modules/Auth/Enums/AuthMailKind";
import { AuthError } from "@voltis/modules/Auth/Errors/AuthError";

/**
 * Thrown by a call that would send an auth email when the app named no
 * mail class for that email in `Auth.configure()`. The email is the
 * app's own class, on a base of the framework's, so the framework has
 * nothing to send until the app names one.
 *
 * It is decided before any address is looked up, so it never says
 * whether an address has an account.
 */
export class AuthMailNotConfiguredError extends AuthError
{
    public static override readonly displayName: string = "AuthMailNotConfiguredError";

    public override readonly code = "auth-mail-not-configured" as const;

    /** The call that would have sent the email, such as `Passwords.sendResetLink()`. */
    public readonly call: string;

    public readonly mailKind: AuthMailKind;

    /** The key of `Auth.configure()`'s `mail` object to add, such as `passwordReset`. */
    public readonly declarationKey: string;

    /** The framework's base the app's mail class extends, such as `PasswordResetMail`. */
    public readonly baseClassName: string;

    public constructor(
        call: string,
        mailKind: AuthMailKind,
        declarationKey: string,
        baseClassName: string,
        options?: { cause?: unknown }
    )
    {
        super(
            `${call} sends an email, and Auth.configure() was given no mail class for it. Write a mail class that extends ` +
            `${baseClassName} from 'voltis/auth', and name it in the call: Auth.configure({ users, mail: { ${declarationKey}: YourMailClass } }).`,
            options
        );
        this.name = "AuthMailNotConfiguredError";
        this.call = call;
        this.mailKind = mailKind;
        this.declarationKey = declarationKey;
        this.baseClassName = baseClassName;
    }
}
