import { ForbiddenException, Middleware } from 'voltis/http';
import type { Context, HttpResponse, MiddlewareNext } from 'voltis/http';

/**
 * Keeps a route to the app's admins: a signed-in user whose `isAdmin`
 * column is true. Anyone else is answered with a 403.
 *
 * It goes on a route beside the auth group, which is what refuses a
 * visitor who is not signed in:
 *
 *     router.group({ middleware: [HttpGroup.Web, HttpGroup.Auth, RequireAdminMiddleware] }, ...)
 *
 * It reads `context.user`, the user the request acts as. An admin who
 * is signed in as another user is therefore judged as that user, and
 * is not an admin while it lasts.
 *
 * The framework has no roles or permissions yet, so one column and one
 * middleware of the app's own is how this app marks an admin-only
 * route.
 */
export class RequireAdminMiddleware extends Middleware
{
    public static readonly displayName: string = 'RequireAdminMiddleware';

    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        if (context.auth.userOrFail().isAdmin === false)
        {
            throw new ForbiddenException('Only an admin can do this.');
        }

        return next();
    }
}
