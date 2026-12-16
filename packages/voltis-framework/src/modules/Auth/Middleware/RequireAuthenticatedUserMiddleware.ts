import type { AuthLifecycle } from "#voltis/modules/Auth/AuthLifecycle";
import type { GuestRefusal } from "#voltis/modules/Auth/Internal/GuestRefusal";
import type { Context } from "#voltis/modules/Http/Context";
import type { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import { Middleware } from "#voltis/modules/Http/Middleware/Middleware";
import type { MiddlewareNext } from "#voltis/modules/Http/Middleware/Types/MiddlewareNext";

/**
 * Refuses a guest: the route it runs on needs a signed-in user. It is
 * what the auth group holds, and it goes beside the web group, never
 * in its place:
 *
 *     router.group({ middleware: [HttpGroup.Web, HttpGroup.Auth] }, ...);
 *
 * A script that is not signed in gets a `401`. A browser asking for a
 * page is sent to `auth.pages.signIn`, and for a `GET` the address
 * carries the page it asked for, as `next`.
 *
 * It only reads who is signed in, which the web group's
 * `LoadAuthenticatedUserMiddleware` found out. On a route that
 * middleware did not run on it throws `AuthNotStartedError`, so a
 * forgotten web group is never an open route.
 */
export class RequireAuthenticatedUserMiddleware extends Middleware
{
    public static readonly displayName: string = "RequireAuthenticatedUserMiddleware";

    public constructor(
        private readonly lifecycle: AuthLifecycle,
        private readonly guestRefusal: GuestRefusal
    )
    {
        super();
    }

    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        if (this.lifecycle.requireStarted(context, "RequireAuthenticatedUserMiddleware").isAuthenticated)
        {
            return next();
        }

        return this.guestRefusal.refuse(context);
    }
}
