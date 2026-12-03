import type { RouteMeta, RouteRecordRaw } from 'vue-router';

// What a page's route declares for it, read through to.meta: the title the
// browser shows for the page, and what the page needs of sign-in. The three
// sign-in fields are read by shared/resources/auth.ts, before the page opens.
declare module 'vue-router'
{
    interface RouteMeta
    {
        title: string;

        /**
         * The page uses sign-in without needing a signed-in user, as the
         * sign-in page itself does. While sign-in is not set up, it shows
         * the set-up steps in its place.
         */
        usesAuth?: boolean;

        /** Only a signed-in user sees the page. A visitor is sent to the sign-in page. */
        requiresAuth?: boolean;

        /**
         * Only a signed-in user whose email address is verified sees the
         * page. One whose address is not is sent to the verify page.
         */
        requiresVerifiedEmail?: boolean;
    }
}

/**
 * A page's route for the Vue router: Vue Router's own route record, with
 * its meta required, so a route that declares no title for its page fails
 * the front-end type-check.
 */
export type PageRoute = RouteRecordRaw & { readonly meta: RouteMeta };
