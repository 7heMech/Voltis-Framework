import { VoltisClient } from 'voltis/client';
import { usersPages } from '@modules/Users/Interface/Routes/users.pages';
import { auth } from '@shared/resources/auth';
import { router } from '@shared/resources/router';

/**
 * Sends the page to `pagePath`, with the page the person is on as `next`,
 * so they come back to it afterwards. A page that is already there stays.
 */
async function moveKeepingNext(pagePath: string): Promise<void>
{
    const currentRoute = router.currentRoute.value;

    if (currentRoute.path === pagePath)
    {
        return;
    }

    await router.push({ path: pagePath, query: { next: currentRoute.fullPath } });
}

/**
 * The client every page calls the application through. It sends and reads
 * JSON, with the session's cookie and its CSRF token, and only to this
 * application's own address.
 *
 * Two answers of the server's are dealt with here, once, for every page:
 *
 * - A 401: nobody is signed in, most often because the session ended
 *   while the page was open. The page goes to the sign-in page.
 * - A 403 whose code is `email_unverified`: the route needs a verified
 *   email address, and the signed-in user's is not. The page goes to the
 *   verify page, which says why.
 *
 * The call that was refused still throws once the page has moved, so the
 * code that made it stops there.
 *
 * A call waits thirty seconds for the server (timeoutMs), then fails with
 * RequestTimedOutError, which each page catches as it catches any other
 * failure. A call that is meant to take longer passes its own timeoutMs.
 *
 * The pages open with no CSRF token, so before the first request that
 * needs one, the client asks /data/csrf-token for it
 * (shared/Interface/Routes/csrf.routes.ts). After the person signs out,
 * the page calls client.forgetCsrfToken(), since the token belonged to
 * the session that ended, and the next such request asks again.
 */
export const client = new VoltisClient({
    csrfTokenPath: '/data/csrf-token',
    timeoutMs: 30_000,

    onUnauthenticated: async function (): Promise<void>
    {
        // The session most often ended while the page was open, and its
        // token with it.
        client.forgetCsrfToken();
        auth.forgetUser();

        await moveKeepingNext(usersPages.signIn);
    },

    onEmailUnverified: async function (): Promise<void>
    {
        await moveKeepingNext(usersPages.verifyEmail);
    },
});
