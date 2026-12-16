import type { RequestAuth } from "#voltis/modules/Auth/RequestAuth";
import type { AuthUser } from "#voltis/modules/Auth/Types/AuthUser";
import type { Context } from "#voltis/modules/Http/Context";
import type { ServedRoute } from "#voltis/modules/Http/Routing/Types/ServedRoute";

/**
 * What the HTTP module needs of the auth system, as a contract of its
 * own: the Auth module implements it, and nothing here loads that
 * module's code. A kernel given no binding serves requests without
 * auth, and `context.auth` then throws.
 */
export interface RequestAuthBinding
{
    /**
     * The sign-in state of `context`'s request. Throws when the request
     * has none: its route does not run the middleware that loads the
     * signed-in user.
     */
    authFor(context: Context): RequestAuth;

    /**
     * The signed-in user of `context`'s request, or `null` for a guest.
     * Throws as `authFor()` does on a route with no sign-in state.
     */
    userFor(context: Context): AuthUser | null;

    /**
     * Whether `context`'s request has sign-in state, so `authFor()` and
     * `userFor()` would answer. It reads nothing and starts nothing.
     */
    hasAuth(context: Context): boolean;

    /**
     * Run by the server as it starts, with every route it will answer,
     * so that an app whose routes need the auth system and that never
     * set it up does not start. It throws to stop the server, and logs
     * what is only worth a warning.
     */
    checkBeforeServing(servedRoutes: readonly ServedRoute[]): void;
}
