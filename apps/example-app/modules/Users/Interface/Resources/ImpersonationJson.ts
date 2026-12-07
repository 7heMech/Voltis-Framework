import type { UserJson } from '@modules/Users/Interface/Resources/UserJson';

/**
 * An admin signed in as another user, as the app tells a page, for the
 * banner that says so.
 * The browser's code imports this file, so it imports nothing the
 * server runs on.
 */
export type ImpersonationJson = {
    /** The admin who is signed in as the other user. */
    readonly impersonator: UserJson;

    /**
     * How many seconds are left before it ends by itself. The server
     * works this out against its own clock, so a browser whose clock is
     * wrong still counts down correctly.
     */
    readonly secondsLeft: number;
};
