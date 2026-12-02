import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { Middleware } from "@voltis/modules/Http/Middleware/Middleware";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";

/**
 * Marks a route that still runs for a request that would change
 * something, made while signed in as another user in read-only mode.
 * The route that stops an impersonation carries it, since stopping is a
 * `POST`:
 *
 *     group.post('/action/admin/impersonation/stop', ImpersonationController.stop)
 *         .middleware(AllowWritesWhileImpersonatingMiddleware);
 *
 * It does nothing when it runs. `LoadAuthenticatedUserMiddleware` runs
 * ahead of a route's own middleware, and reads whether the matched
 * route's middleware holds this class, which is what lets the request
 * through.
 */
export class AllowWritesWhileImpersonatingMiddleware extends Middleware
{
    public static readonly displayName: string = "AllowWritesWhileImpersonatingMiddleware";

    public async handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        // Nothing to do here: what this class does is be in the route's
        // middleware. The loader, which runs before this, looks for it
        // there to decide whether the request may change something.
        return next();
    }
}
