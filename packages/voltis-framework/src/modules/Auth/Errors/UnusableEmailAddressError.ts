import { AuthError } from "#voltis/modules/Auth/Errors/AuthError";

/**
 * Thrown by a call that changes a user's email address when the new
 * address it was given cannot be one: it is not text, it is not ASCII,
 * it is longer than 254 bytes, or a mail server would not take it.
 *
 * It is not a validation failure a visitor is shown: an app checks an
 * address in its request class, and this is what reaches a call that
 * was handed something a request class would have refused. The message
 * never repeats the address.
 */
export class UnusableEmailAddressError extends AuthError
{
    public static override readonly displayName: string = "UnusableEmailAddressError";

    public override readonly code = "auth-unusable-email-address" as const;

    /** The call that was given the address, such as `Auth.changeEmail()`. */
    public readonly call: string;

    public constructor(call: string, options?: { cause?: unknown })
    {
        super(
            `${call} cannot use the email address it was given: it must be ASCII text of at most 254 bytes that a mail server accepts.`,
            options
        );
        this.name = "UnusableEmailAddressError";
        this.call = call;
    }
}
