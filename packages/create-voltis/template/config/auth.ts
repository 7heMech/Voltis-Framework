import { Duration } from 'voltis/datetime';
import type { AuthConfigShape } from 'voltis/auth';
import { usersPages } from '@modules/Users/Interface/Routes/users.pages';

export const authConfig: AuthConfigShape = {
    /**
     * The addresses of this app's own auth pages. The framework sends a
     * browser to one of them, or puts one in an email it sends. Each is a
     * path inside the app, such as '/sign-in', never a full URL.
     *
     * Each is read from usersPages, the file the server's page routes and
     * the Vue router read too, so a page's address is written once. That
     * file holds plain values and imports nothing, which is what lets the
     * browser's code import it: this file is never imported by the browser.
     *
     * They are used only for a request that asks for a page. A script that
     * asks for JSON is never redirected: it gets a 401 or a 403.
     */
    pages: {
        /**
         * The sign-in page. A browser that asks for a page on a route
         * that needs a signed-in user, with nobody signed in, is sent
         * here by the server. This app's pages are Vue pages whose
         * routes sit outside every group, so for them the router's guard
         * in shared/resources/auth.ts sends the visitor here instead.
         */
        signIn: usersPages.signIn,

        /**
         * Where the server sends a signed-in user's browser when it asks
         * for a page on a route that is only for visitors who are not
         * signed in (one with RequireGuestMiddleware). This app's sign-in
         * and sign-up pages are Vue pages whose routes sit outside every
         * group, so the server never sends a browser here from them.
         */
        home: usersPages.home,

        /**
         * The page that asks a user to verify their email address, where
         * they type their code in. The verification email links to it. A
         * browser that asks for a page on a route that needs a verified
         * address, while the signed-in user's is not, is sent here by the
         * server. For this app's Vue pages, the router's guard in
         * shared/resources/auth.ts does it instead.
         */
        verifyEmail: usersPages.verifyEmail,

        // The page the link in a password reset email opens.
        resetPassword: usersPages.resetPassword,

        /**
         * The page the link in a first-password email opens, for an
         * account that was made for someone with no password.
         */
        setPassword: usersPages.setPassword,

        /**
         * The page the link in a magic sign-in email opens. The starter
         * kit has no such page, and sends no magic link until a module
         * names a mail class for one in Auth.configure(), so this address
         * is written here until the app adds the page to usersPages.
         */
        magicLink: '/sign-in/link',
    },

    passwords: {
        // How long a password reset link works for.
        linkExpiry: Duration.ofMinutes(10),

        /**
         * How long a first-password link works for. It is longer, since
         * the person it is sent to may not open the email for hours.
         */
        firstPasswordLinkExpiry: Duration.ofHours(24),

        /**
         * A new reset link is not sent to a user within this long of the
         * last one.
         */
        resendAfter: Duration.ofMinutes(2),

        // The table reset links are kept in.
        table: 'reset_tokens',
    },

    verification: {
        // How long an email verification code works for.
        codeExpiry: Duration.ofMinutes(15),

        // How many wrong tries a code is given before it stops working.
        maxAttempts: 5,

        /**
         * A new code is not sent to a user within this long of the last
         * one.
         */
        resendAfter: Duration.ofMinutes(2),

        // The table verification codes are kept in.
        table: 'email_verification_codes',
    },

    emailChange: {
        /**
         * How long a change of email address a user asked for waits to
         * be confirmed before it is dropped, counted from when its
         * newest code was asked for. Its code works for the shorter time
         * above, and the user can have a new one sent while it waits.
         */
        pendingExpiry: Duration.ofDays(2),
    },

    magicLinks: {
        // How long a magic sign-in link works for.
        linkExpiry: Duration.ofMinutes(5),

        /**
         * A new magic link is not sent to a user within this long of the
         * last one.
         */
        resendAfter: Duration.ofMinutes(2),

        // The table magic links are kept in.
        table: 'magic_login_links',
    },

    impersonation: {
        /**
         * true refuses every request that would change something while
         * signed in as another user, unless its route allows it.
         */
        readOnly: true,

        /**
         * How long signing in as another user lasts before it ends by
         * itself.
         */
        maxDuration: Duration.ofMinutes(60),
    },

    mail: {
        /**
         * true sends each auth email through the queue, by a job. false
         * sends it inside the request that asked for it, with no job.
         */
        queued: true,

        /**
         * Where the job is queued. null takes the default of
         * config/queue.ts for each.
         */
        connection: null,
        queue: null,
    },

    streams: {
        /**
         * How often the sessions behind open streams are checked, so a
         * signed-out user's stream is closed. null turns the check off.
         */
        recheckInterval: Duration.ofSeconds(30),
    },

    prune: {
        /**
         * The queue connection the hourly removal of expired links and
         * codes, and of changes of address that waited too long, is
         * scheduled on, when it has the database driver. On a connection
         * with any other driver nothing is scheduled, and the removal is
         * run by hand with `bun voltis auth:prune`. null takes the
         * default one.
         */
        queueConnection: null,
    },
};
