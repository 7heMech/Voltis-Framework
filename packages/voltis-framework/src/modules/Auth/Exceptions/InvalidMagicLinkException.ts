import { ValidationException } from "#voltis/modules/Validation/Exceptions/ValidationException";

/**
 * Thrown by `context.auth.authenticateWithMagicLink()` when the token
 * it is given signs nobody in. It has one message for every reason: a
 * token that was never made, one already used, one that has expired,
 * one a newer link replaced, one sent to an address the account has
 * since moved away from, and one whose user is gone or whose address is
 * not verified all answer the same.
 *
 * It extends `ValidationException`, so it is answered exactly as a
 * failed check of the `token` field is: a `422` for a script, and a
 * redirect back to the form for a browser.
 */
export class InvalidMagicLinkException extends ValidationException
{
    public static override readonly displayName: string = "InvalidMagicLinkException";

    /** The one message a link that signs nobody in is answered with. */
    public static readonly MESSAGE: string = "This sign-in link is no longer valid. Ask for a new one.";

    public constructor(options?: { cause?: unknown })
    {
        super({ token: [InvalidMagicLinkException.MESSAGE] }, InvalidMagicLinkException.MESSAGE, options);
        this.name = "InvalidMagicLinkException";
    }
}
