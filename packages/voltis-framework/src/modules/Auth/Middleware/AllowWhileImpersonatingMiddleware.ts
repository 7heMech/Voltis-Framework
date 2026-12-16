import type { Context } from "#voltis/modules/Http/Context";
import type { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import { Middleware } from "#voltis/modules/Http/Middleware/Middleware";
import type { MiddlewareNext } from "#voltis/modules/Http/Middleware/Types/MiddlewareNext";

/**
 * Marks a route that runs while signed in as another user in read-only
 * mode, whatever its method. Read-only mode refuses every request whose
 * method could change something (`POST`, `PUT`, `PATCH`, `DELETE`),
 * since it judges the method and not what the route does, so a route
 * that only reads through a `POST`, such as a search, carries this
 * mark, and so does the route that stops an impersonation:
 *
 *     group.post('/action/admin/impersonation/stop', ImpersonationController.stop)
 *         .middleware(AllowWhileImpersonatingMiddleware);
 *
 * It is the opposite of `RefuseWhileImpersonatingMiddleware`, which
 * keeps a route out of reach in either mode. It does nothing when it
 * runs. `LoadAuthenticatedUserMiddleware` runs ahead of a route's own
 * middleware, and reads whether the matched route's middleware holds
 * this class, which is what lets the request through.
 */
export class AllowWhileImpersonatingMiddleware extends Middleware
{
    public static readonly displayName: string = "AllowWhileImpersonatingMiddleware";

    public async handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        // Nothing to do here: what this class does is be in the route's
        // middleware. The loader, which runs before this, looks for it
        // there to decide whether the request may run in read-only mode.
        return next();
    }
}
