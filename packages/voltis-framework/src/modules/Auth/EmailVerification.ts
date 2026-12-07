import type { EmailVerifier } from "@voltis/modules/Auth/EmailVerifier";
import { getGlobalEmailVerifier, setGlobalEmailVerifier } from "@voltis/modules/Auth/Internal/GlobalEmailVerifierAccessor";
import type { AuthUser } from "@voltis/modules/Auth/Types/AuthUser";
import type { VerificationCodeStatus } from "@voltis/modules/Auth/Types/VerificationCodeStatus";
import type { VerificationSendReport } from "@voltis/modules/Auth/Types/VerificationSendReport";

/**
 * Static facade for email verification: mailing a user their code,
 * saying how that code stands, and marking their address verified
 * when they type it in.
 *
 *   ```ts
 *   await EmailVerification.send(context.auth.userOrFail());
 *   const codeStatus = await EmailVerification.codeStatus(context.auth.userOrFail());
 *   await EmailVerification.verify(context.auth.userOrFail(), input.code);
 *   ```
 *
 * Each takes the signed-in user, so an address is verified only from
 * the account's own session. Each call delegates to the bound
 * `EmailVerifier`, which code with a constructor can also inject by its
 * type: the facade and the injected object are the same instance.
 */
export abstract class EmailVerification
{
    public static readonly displayName: string = "EmailVerification";

    /**
     * Mails the user a verification code, and answers what it did, as
     * `outcome`: `requested`, `too-soon`, `already-verified` or
     * `send-failed`. A failed send carries its `error`, and is answered,
     * never thrown.
     */
    public static async send(user: AuthUser): Promise<VerificationSendReport>
    {
        return await getGlobalEmailVerifier().send(user);
    }

    /**
     * How the user's verification code stands, for the page where it
     * is typed in: its `codeState` (`usable`, `no-longer-usable` or
     * `send-failed`), when its email was sent and when it stops
     * working. `null` when no code was asked for, the address is
     * verified, or a queue worker has not made the code yet.
     */
    public static async codeStatus(user: AuthUser): Promise<VerificationCodeStatus | null>
    {
        return await getGlobalEmailVerifier().codeStatus(user);
    }

    /**
     * Marks the user's address verified when `code` is the code mailed
     * to it. A code that does not pass throws
     * `InvalidVerificationCodeException`.
     */
    public static async verify(user: AuthUser, code: string): Promise<void>
    {
        await getGlobalEmailVerifier().verify(user, code);
    }

    /**
     * Replaces the bound verifier. For tests: an injected
     * `EmailVerifier` resolved before the call is not replaced with it.
     */
    public static bind(verifier: EmailVerifier): void
    {
        setGlobalEmailVerifier(verifier);
    }

    /** The bound `EmailVerifier`. */
    public static current(): EmailVerifier
    {
        return getGlobalEmailVerifier();
    }
}
