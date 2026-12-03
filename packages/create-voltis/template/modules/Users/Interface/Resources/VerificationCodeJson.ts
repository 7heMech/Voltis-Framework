/**
 * How the signed-in user's verification code stands, as the app sends
 * it to the verify page: what VerificationCodeResource builds. The
 * browser's code imports this file, so it imports nothing the server
 * runs on.
 */
export type VerificationCodeJson = {
    /**
     * 'usable', 'no-longer-usable' once the code has expired or had its
     * last wrong try, or 'send-failed' when its email could not be sent.
     */
    readonly codeState: 'usable' | 'no-longer-usable' | 'send-failed';

    /** When the code stops working, as an ISO time, or null when there is no code. */
    readonly codeExpiresAt: string | null;
};
