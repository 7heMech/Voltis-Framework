import { AuthError } from "@voltis/modules/Auth/Errors/AuthError";

/**
 * Thrown by a call that sets a password when the new password it was
 * given cannot be one: it is not text, it is empty, or it is not
 * well-formed text. A lone surrogate has no UTF-8 form, so every such
 * password would be hashed as the same bytes.
 *
 * It is not a validation failure a visitor is shown: an app checks a
 * new password in its request class, and this is what reaches a call
 * that was handed something a request class would have refused. The
 * message never repeats the password.
 */
export class UnusablePasswordError extends AuthError
{
    public static override readonly displayName: string = "UnusablePasswordError";

    public override readonly code = "auth-unusable-password" as const;

    /** The call that was given the password, such as `Passwords.reset()`. */
    public readonly call: string;

    public constructor(call: string, options?: { cause?: unknown })
    {
        super(`${call} cannot use the new password it was given: it must be well-formed text that is not empty.`, options);
        this.name = "UnusablePasswordError";
        this.call = call;
    }
}
