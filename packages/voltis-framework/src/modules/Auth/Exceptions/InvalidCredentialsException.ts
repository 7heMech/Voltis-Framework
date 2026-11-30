import { ValidationException } from "@voltis/modules/Validation/Exceptions/ValidationException";

/**
 * Thrown by `context.auth.authenticate()` when the sign-in fails. It
 * has one message for every way a sign-in can fail: an address with no
 * account, a wrong password, an account with no password and a stored
 * hash that cannot be read all answer the same, so the answer never
 * says which addresses have accounts.
 *
 * It extends `ValidationException`, so it is answered exactly as a
 * failed check of the `email` field is: a `422` for a script, and a
 * redirect back to the form, with the message and what was typed, for a
 * browser.
 */
export class InvalidCredentialsException extends ValidationException
{
    public static override readonly displayName: string = "InvalidCredentialsException";

    /** The one message a failed sign-in is answered with. */
    public static readonly MESSAGE: string = "The email address or password is incorrect.";

    public constructor(options?: { cause?: unknown })
    {
        super({ email: [InvalidCredentialsException.MESSAGE] }, InvalidCredentialsException.MESSAGE, options);
        this.name = "InvalidCredentialsException";
    }
}
