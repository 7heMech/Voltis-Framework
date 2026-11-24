import type { PageRoute } from '@shared/resources/PageRoute';
import { calendarPages } from '@modules/Calendar/Interface/Routes/calendar.pages';

// The calendar's pages, for the Vue router. Each address comes from the
// page-path file the server's routes read too. A page's component is loaded
// when the page is first opened, so each page is its own file in the build.
export const calendarRoutes: PageRoute[] = [
    {
        path: calendarPages.index,
        name: 'calendar.index',
        component: () => import('@modules/Calendar/resources/pages/CalendarIndex.vue'),
        meta: { title: 'Calendar' },
    },
    {
        path: calendarPages.show,
        name: 'calendar.show',
        component: () => import('@modules/Calendar/resources/pages/CalendarEvent.vue'),
        meta: { title: 'Event' },
    },
];
