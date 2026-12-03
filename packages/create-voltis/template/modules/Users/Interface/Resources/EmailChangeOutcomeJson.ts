/**
 * What asking for a change of email address, or for a new code for one,
 * came to, as the app answers the profile page. The browser's code
 * imports this file, so it imports nothing the server runs on.
 */
export type EmailChangeOutcomeJson = {
    /**
     * 'requested' when a code is on its way to the new address,
     * 'too-soon' when one was sent a moment ago, 'send-failed' when the
     * email is sent inside the request and could not be, or
     * 'nothing-pending' when a new code was asked for and no change
     * waits.
     */
    readonly outcome: 'requested' | 'too-soon' | 'send-failed' | 'nothing-pending';
};
