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
 */
export const client = new VoltisClient({
    onUnauthenticated: async function (): Promise<void>
    {
        auth.forgetUser();

        await moveKeepingNext(usersPages.signIn);
    },

    onEmailUnverified: async function (): Promise<void>
    {
        await moveKeepingNext(usersPages.verifyEmail);
    },
});
