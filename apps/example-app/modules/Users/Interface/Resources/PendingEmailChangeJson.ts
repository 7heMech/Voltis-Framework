/**
 * A change of email address that waits to be confirmed, as the app
 * sends one to a page: what PendingEmailChangeResource builds. The
 * browser's code imports this file, so it imports nothing the server
 * runs on.
 */
export type PendingEmailChangeJson = {
    /** The address the user asked to change to. */
    readonly email: string;

    /**
     * How the change's code stands: 'being-sent', 'usable',
     * 'no-longer-usable' once it has expired or had its last wrong try,
     * or 'send-failed' when its email could not be sent.
     */
    readonly codeState: 'being-sent' | 'usable' | 'no-longer-usable' | 'send-failed';

    /** When the code stops working, as an ISO time, or null while there is no code. */
    readonly codeExpiresAt: string | null;

    /** When the change is dropped if it is not confirmed, as an ISO time. */
    readonly expiresAt: string;
};
