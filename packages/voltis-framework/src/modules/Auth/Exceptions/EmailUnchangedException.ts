import { ValidationException } from "@voltis/modules/Validation/Exceptions/ValidationException";

/**
 * Thrown by `context.auth.requestEmailChange()` and
 * `Auth.changeEmail()` when the new address is the one the account
 * already has, compared without regard to letter case. Nothing is sent
 * and nothing is changed.
 *
 * It extends `ValidationException`, so it is answered exactly as a
 * failed check of the `email` field is: a `422` for a script, and a
 * redirect back to the form for a browser.
 */
export class EmailUnchangedException extends ValidationException
{
    public static override readonly displayName: string = "EmailUnchangedException";

    public static readonly MESSAGE: string = "This is already the account's email address.";

    public constructor(options?: { cause?: unknown })
    {
        super({ email: [EmailUnchangedException.MESSAGE] }, EmailUnchangedException.MESSAGE, options);
        this.name = "EmailUnchangedException";
    }
}
