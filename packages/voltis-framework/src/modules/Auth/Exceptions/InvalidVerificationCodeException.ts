import { ValidationException } from "@voltis/modules/Validation/Exceptions/ValidationException";

/**
 * Thrown by `EmailVerification.verify()` when the code the signed-in
 * user typed does not verify their address, and by
 * `context.auth.confirmEmailChange()` when it does not confirm their
 * change of address.
 *
 * It says which of two things happened, since only the account's own
 * signed-in user can reach it, so it tells nobody else anything: the
 * code was wrong and can be tried again, or no code of theirs works any
 * longer and a new one must be sent. The second covers a code that has
 * expired, one that has had its last wrong try, one a newer code
 * replaced, one sent to an address the account has since moved away
 * from, and a change of address that no longer waits.
 *
 * It extends `ValidationException`, so it is answered exactly as a
 * failed check of the `code` field is: a `422` for a script, and a
 * redirect back to the form for a browser.
 */
export class InvalidVerificationCodeException extends ValidationException
{
    public static override readonly displayName: string = "InvalidVerificationCodeException";

    public static readonly WRONG_CODE_MESSAGE: string = "That code is not correct. Check it and try again.";

    public static readonly NEW_CODE_NEEDED_MESSAGE: string = "That code no longer works. Ask for a new one.";

    /**
     * `true` when no code of the user's works any longer, so the page
     * should offer to send a new one. `false` when the code was wrong
     * and another try is allowed.
     */
    public readonly needsNewCode: boolean;

    public constructor(needsNewCode: boolean, options?: { cause?: unknown })
    {
        const message = needsNewCode
            ? InvalidVerificationCodeException.NEW_CODE_NEEDED_MESSAGE
            : InvalidVerificationCodeException.WRONG_CODE_MESSAGE;

        super({ code: [message] }, message, options);
        this.name = "InvalidVerificationCodeException";
        this.needsNewCode = needsNewCode;
    }
}
