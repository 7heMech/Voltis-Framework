import { ValidationException } from "#voltis/modules/Validation/Exceptions/ValidationException";

/**
 * Thrown by `context.auth.changePassword()` and
 * `context.auth.requestEmailChange()` when the current password the
 * signed-in user gave is not theirs. It is also the answer when the
 * account has no password, and, for a change of password, when the
 * password was changed by another request between the check and the
 * write.
 *
 * It extends `ValidationException`, so it is answered exactly as a
 * failed check of the `currentPassword` field is: a `422` for a script,
 * and a redirect back to the form for a browser.
 */
export class IncorrectPasswordException extends ValidationException
{
    public static override readonly displayName: string = "IncorrectPasswordException";

    public static readonly MESSAGE: string = "The current password is incorrect.";

    public constructor(options?: { cause?: unknown })
    {
        super({ currentPassword: [IncorrectPasswordException.MESSAGE] }, IncorrectPasswordException.MESSAGE, options);
        this.name = "IncorrectPasswordException";
    }
}
