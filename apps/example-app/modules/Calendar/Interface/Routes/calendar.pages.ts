/**
 * The addresses of the calendar's pages. The server's routes and the Vue
 * router both read them from here, so each address is written once. A
 * parameter is written `:name`, which both routers read the same way.
 *
 * The browser's code imports this file, so it is part of the browser's
 * code and imports nothing the server runs on: the build, the Vite
 * development server and the front-end type-check each refuse an import
 * of voltis/* here, which is server code.
 */
export const calendarPages = {
    index: '/calendar',
    show: '/calendar/:id',
} as const;
