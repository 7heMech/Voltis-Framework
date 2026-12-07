import { createRouter, createWebHistory, isNavigationFailure } from 'vue-router';
import type { PageRoute } from '@shared/resources/PageRoute';
import { calendarRoutes } from '@modules/Calendar/resources/routes';
import { usersRoutes } from '@modules/Users/resources/routes';
import NotFound from '@shared/resources/pages/NotFound.vue';

// Each module lists its pages in its own resources/routes.ts. Add a new
// module's list here, and give each of its pages a route on the server too,
// in the module's Interface/Routes/, so the page's address answers 200.
const routes: PageRoute[] = [
    ...calendarRoutes,
    ...usersRoutes,

    // Any other address. The server answered it with the shell and a 404,
    // through the fallback route, and this is the page that 404 shows.
    {
        path: '/:pathMatch(.*)*',
        name: 'not-found',
        component: NotFound,
        meta: { title: 'Page not found' },
    },
];

export const router = createRouter({
    history: createWebHistory(),
    routes: routes,
});

// The application's name, which the shell writes from app.name.
const applicationName = document.querySelector('meta[name="application-name"]')?.getAttribute('content') ?? null;

// The browser's title for each page: the page's own title, then the
// application's name, as the server-rendered pages write theirs. It is set
// once the router has moved to the page, and left as it was when a move
// was cancelled or failed.
router.afterEach(function (to, _from, failure)
{
    if (isNavigationFailure(failure))
    {
        return;
    }

    document.title = applicationName === null ? to.meta.title : `${to.meta.title} · ${applicationName}`;
});
