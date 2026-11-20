/**
 * The addresses of the Welcome module's pages. The server's routes and the
 * Vue router both read them from here, so each address is written once.
 *
 * The browser's code imports this file, so it is part of the browser's
 * code and imports nothing the server runs on: the build, the Vite
 * development server and the front-end type-check each refuse an import
 * of voltis/* here, which is server code.
 */
export const welcomePages = {
    index: '/',
} as const;
