/**
 * What asking for a verification code came to, as the app answers the
 * verify page's "send me a code" button. The browser's code imports
 * this file, so it imports nothing the server runs on.
 */
export type VerificationSendJson = {
    /**
     * 'requested' when a code is on its way, 'too-soon' when one was
     * sent a moment ago, 'already-verified', or 'send-failed' when the
     * email is sent inside the request and could not be.
     */
    readonly outcome: 'requested' | 'too-soon' | 'already-verified' | 'send-failed';
};
