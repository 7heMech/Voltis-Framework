import { ValidationException } from "@voltis/modules/Validation/Exceptions/ValidationException";

/**
 * Thrown by `Passwords.reset()` when the token it is given is not one
 * that sets a password. It has one message for every reason: a token
 * that was never made, one already used, one that has expired, one a
 * newer link replaced, one sent to an address the account has since
 * moved away from, and one whose user is gone all answer the same.
 *
 * It extends `ValidationException`, so it is answered exactly as a
 * failed check of the `token` field is: a `422` for a script, and a
 * redirect back to the form for a browser.
 */
export class InvalidResetLinkException extends ValidationException
{
    public static override readonly displayName: string = "InvalidResetLinkException";

    /** The one message a link that sets no password is answered with. */
    public static readonly MESSAGE: string = "This link is no longer valid. Ask for a new one.";

    public constructor(options?: { cause?: unknown })
    {
        super({ token: [InvalidResetLinkException.MESSAGE] }, InvalidResetLinkException.MESSAGE, options);
        this.name = "InvalidResetLinkException";
    }
}
