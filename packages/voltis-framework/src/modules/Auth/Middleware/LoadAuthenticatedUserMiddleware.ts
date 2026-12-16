import type { AuthLifecycle } from "#voltis/modules/Auth/AuthLifecycle";
import type { Context } from "#voltis/modules/Http/Context";
import type { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import { Middleware } from "#voltis/modules/Http/Middleware/Middleware";
import type { MiddlewareNext } from "#voltis/modules/Http/Middleware/Types/MiddlewareNext";

/**
 * Finds out who is signed in: `context.auth` and `context.user` work
 * on every route this middleware runs on. It belongs in the web group,
 * after the session and the CSRF check:
 *
 *     group.add(HttpGroup.Web, [SessionMiddleware, VerifyCsrfTokenMiddleware, LoadAuthenticatedUserMiddleware]);
 *
 * It refuses nobody. A guest's request goes on with `context.user` as
 * `null`, at the cost of no read. For a session with a user it reads
 * that user's row once, and a session whose user is gone, or was signed
 * out everywhere since it was made, is ended and treated as a guest's.
 * `RequireAuthenticatedUserMiddleware`, in the auth group, is what
 * refuses a guest.
 *
 * Every response of a route it runs on is marked private to caches.
 */
export class LoadAuthenticatedUserMiddleware extends Middleware
{
    public static readonly displayName: string = "LoadAuthenticatedUserMiddleware";

    public constructor(private readonly lifecycle: AuthLifecycle)
    {
        super();
    }

    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        await this.lifecycle.start(context);

        return next();
    }
}
