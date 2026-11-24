import type { PageRoute } from '@shared/resources/PageRoute';
import { welcomePages } from '@modules/Welcome/Interface/Routes/welcome.pages';

// The Welcome module's pages, for the Vue router. Each address comes from
// the page-path file the server's routes read too. A page's component is
// loaded when the page is first opened, so each page is its own file in
// the build.
export const welcomeRoutes: PageRoute[] = [
    {
        path: welcomePages.index,
        name: 'welcome',
        component: () => import('@modules/Welcome/resources/pages/Welcome.vue'),
        meta: { title: 'Welcome' },
    },
];
