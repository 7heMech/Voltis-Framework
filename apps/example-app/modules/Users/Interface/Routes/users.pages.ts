/**
 * The addresses of the users module's pages. The server's routes and the
 * Vue router both read them from here, so each address is written once.
 *
 * Five of them are also written in config/auth.ts, under `pages`, where
 * the framework reads them: it sends a browser to one, or puts one in an
 * email. Change an address here and there together.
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
     * signing in with no page asked for, and from "Do this later". This
     * app's front page is rendered by the server and is not one of the
     * Vue application's pages, so its home is the profile page.
     */
    home: '/profile',

    // The page the link in a magic sign-in email opens.
    magicLink: '/sign-in/link',

    // A page only a user with a verified email address can see.
    verifiedOnly: '/verified-only',

    // The signed-in user's activity stream, which ends when they sign out.
    activity: '/profile/activity',

    // The admin's list of users.
    adminUsers: '/admin/users',
} as const;
