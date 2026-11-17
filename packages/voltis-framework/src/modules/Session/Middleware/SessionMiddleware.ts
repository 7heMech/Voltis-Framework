import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { Middleware } from "@voltis/modules/Http/Middleware/Middleware";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";
import type { SessionLifecycle } from "@voltis/modules/Session/SessionLifecycle";

/**
 * Gives a route a session: `context.session` works on every route this
 * middleware runs on.
 *
 *     router.get("/cart", CartController.show)
 *         .middleware(SessionMiddleware);
 *
 * It only starts the session, reading the request's cookie and loading
 * what is stored for it. Saving the session and sending its cookie are
 * the HTTP kernel's work, done as the response is finalised, so they
 * happen when a handler throws too. With `session.enabled` false it
 * passes the request through untouched, and running it twice on one
 * request starts one session.
 *
 * The session's lifecycle is constructor-injected: the middleware is
 * registered as a framework service, so the container hands it over.
 */
export class SessionMiddleware extends Middleware
{
    public static readonly displayName: string = "SessionMiddleware";

    public constructor(private readonly lifecycle: SessionLifecycle)
    {
        super();
    }

    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        await this.lifecycle.start(context);

        return next();
    }
}
