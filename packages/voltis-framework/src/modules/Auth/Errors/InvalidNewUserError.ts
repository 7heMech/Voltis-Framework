import { AuthError } from "@voltis/modules/Auth/Errors/AuthError";

/**
 * Thrown by `Auth.createUser()`, before any SQL, when the address or
 * the password it was given cannot be used: an address that is not
 * ASCII text a mail server takes, or a password that is not text, is
 * empty, or is not well-formed.
 *
 * It is not a validation failure a visitor is shown: an app validates
 * what a form sends in its request class, and this is what reaches a
 * call that was handed something a request class would have refused.
 * The message says what was wrong and never repeats the value.
 */
export class InvalidNewUserError extends AuthError
{
    public static override readonly displayName: string = "InvalidNewUserError";

    public override readonly code = "auth-invalid-new-user" as const;

    /** The part of the input that could not be used: `input`, `email` or `password`. */
    public readonly field: "input" | "email" | "password";

    public constructor(field: "input" | "email" | "password", problemDescription: string, options?: { cause?: unknown })
    {
        super(`Auth.createUser() cannot use what it was given: ${problemDescription}`, options);
        this.name = "InvalidNewUserError";
        this.field = field;
    }
}
