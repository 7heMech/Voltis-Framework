import type { RouteMeta, RouteRecordRaw } from 'vue-router';

// What every page's route declares for it, read through to.meta: the title
// the browser shows for the page.
declare module 'vue-router'
{
    interface RouteMeta
    {
        title: string;
    }
}

/**
 * A page's route for the Vue router: Vue Router's own route record, with
 * its meta required, so a route that declares no title for its page fails
 * the front-end type-check.
 */
export type PageRoute = RouteRecordRaw & { readonly meta: RouteMeta };
