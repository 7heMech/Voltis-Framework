/**
 * The addresses of the users module's pages. The server's routes and the
 * Vue router both read them from here, so each address is written once.
 *
 * config/auth.ts reads the ones the framework needs from here, under
 * `pages`: it sends a browser to one, or puts one in an email. So an
 * address is changed here, and nowhere else.
 *
 * The browser's code imports this file, so it is part of the browser's
 * code and imports nothing the server runs on.
 */
export const usersPages = {
    signIn: '/sign-in',
    signUp: '/sign-up',
    forgotPassword: '/forgot-password',

    // The pages the links in the reset and first-password emails open.
    resetPassword: '/reset-password',
    setPassword: '/set-password',

    verifyEmail: '/verify-email',
    profile: '/profile',

    /**
     * Where a signed-in user goes when nothing says otherwise: after
     * signing in with no page asked for, and from "Do this later". It
     * is the welcome page's address: point it at a page of your own
     * when you delete the Welcome module.
     */
    home: '/',
} as const;
