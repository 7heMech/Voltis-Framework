import type { Context } from "#voltis/modules/Http/Context";
import type { ServedRoute } from "#voltis/modules/Http/Routing/Types/ServedRoute";
import type { RequestEnding } from "#voltis/modules/Http/Session/Types/RequestEnding";
import type { RequestSession } from "#voltis/modules/Session/RequestSession";

/**
 * What the HTTP module needs of the session system, as a contract of its
 * own: the Session module implements it, and nothing here loads that
 * module's code. A kernel given no binding serves requests without
 * sessions.
 */
export interface RequestSessionBinding
{
    /**
     * The session started for `context`'s request. Throws when none was:
     * the request's route has no session middleware.
     */
    sessionFor(context: Context): RequestSession;

    /**
     * Whether a session was started for `context`'s request, so
     * `sessionFor()` would hand one over. It starts nothing and reads
     * nothing from the session.
     */
    hasSession(context: Context): boolean;

    /**
     * Run by the kernel as it finalises the response, on every path it
     * answers: saves what the request changed, queues the session's cookie
     * on the response, and closes the session. A request with no session
     * started is left alone. Called a second time for one request, it saves
     * nothing: it only puts back on the response what the first call put
     * there. It throws when the save itself failed.
     */
    finalise(context: Context, requestEnding: RequestEnding): Promise<void>;

    /**
     * Run by the server as it starts, with every route it will answer,
     * so the session system can say what is worth a warning about how
     * the routes use it.
     */
    checkBeforeServing(servedRoutes: readonly ServedRoute[]): void;
}
