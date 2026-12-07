import type { ImpersonationJson } from '@modules/Users/Interface/Resources/ImpersonationJson';
import type { UserJson } from '@modules/Users/Interface/Resources/UserJson';

/**
 * Who a page's requests act as, as the app answers `GET /data/users/me`.
 * The browser's code imports this file, so it imports nothing the
 * server runs on.
 */
export type CurrentUserJson = {
    /** The user the page acts as, or null for a visitor who is not signed in. */
    readonly user: UserJson | null;

    /**
     * Set while an admin is signed in as `user`: who the admin is, and
     * how long it may still last. null the rest of the time.
     */
    readonly impersonation: ImpersonationJson | null;
};
