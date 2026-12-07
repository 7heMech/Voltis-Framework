import type { RouteMeta, RouteRecordRaw } from 'vue-router';

/**
 * What a page's route declares for it, read through to.meta: the title
 * the browser shows for the page, and whether the page needs to know who
 * is signed in. Before the page opens, the router's guard in
 * shared/resources/auth.ts reads `requiresAuth` and
 * `requiresVerifiedEmail`, and App.vue reads all three sign-in fields: it
 * shows the set-up steps, or that the page cannot load, in place of a
 * page with any of them while sign-in is not set up or the server cannot
 * say who is signed in.
 */
declare module 'vue-router'
{
    interface RouteMeta
    {
        title: string;

        /**
         * The page is part of signing in and needs no signed-in user: the
         * sign-in, sign-up and forgotten-password pages, and the pages a
         * mailed link opens. It still needs sign-in set up and the server
         * to answer who is signed in, as a page with either field below
         * does.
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
