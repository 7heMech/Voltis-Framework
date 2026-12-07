import type { UserJson } from '@modules/Users/Interface/Resources/UserJson';

/**
 * Who a page's requests act as, as the app answers `GET /data/users/me`.
 * The browser's code imports this file, so it imports nothing the
 * server runs on.
 */
export type CurrentUserJson = {
    /** The signed-in user, or null for a visitor who is not signed in. */
    readonly user: UserJson | null;
};
