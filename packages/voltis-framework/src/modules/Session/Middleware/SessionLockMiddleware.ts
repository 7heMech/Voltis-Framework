import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { Middleware } from "@voltis/modules/Http/Middleware/Middleware";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";
import type { SessionLifecycle } from "@voltis/modules/Session/SessionLifecycle";

/**
 * Makes the requests of one session take turns on a route: a request
 * waits until no other holds the session's lock, then works on what the
 * last one saved.
 *
 *     router.post("/cart/items", CartController.add)
 *         .middleware(SessionMiddleware, SessionLockMiddleware);
 *
 * A session's save merges by key, so two requests that change different
 * values both keep their changes without this. It is for a route that
 * reads a value and writes it back, where two requests at once would
 * otherwise each write over the other's.
 *
 * It runs after `SessionMiddleware`: on a request with no session
 * started it throws `SessionNotStartedError`. A session that is not
 * stored yet has no row to lock, so the request passes through, as it
 * does with `session.enabled` false. A wait longer than
 * `session.lock.wait` is answered 503 with `Retry-After`, and inside a
 * database transaction it throws `SessionInTransactionError`. The lock
 * is released when the response is finalised.
 */
export class SessionLockMiddleware extends Middleware
{
    public static readonly displayName: string = "SessionLockMiddleware";

    public constructor(private readonly lifecycle: SessionLifecycle)
    {
        super();
    }

    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        await this.lifecycle.lock(context);

        return next();
    }
}
