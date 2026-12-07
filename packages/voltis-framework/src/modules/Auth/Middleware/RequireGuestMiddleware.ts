import type { AuthLifecycle } from "@voltis/modules/Auth/AuthLifecycle";
import { AlreadyAuthenticatedException } from "@voltis/modules/Auth/Exceptions/AlreadyAuthenticatedException";
import type { Context } from "@voltis/modules/Http/Context";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { Middleware } from "@voltis/modules/Http/Middleware/Middleware";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";

/**
 * Keeps a route to visitors who are not signed in, such as the routes
 * of a sign-in or sign-up page:
 *
 *     router.get('/sign-in', SignInController.show).middleware(RequireGuestMiddleware);
 *
 * A signed-in browser asking for a page is sent to `auth.pages.home`.
 * A signed-in script gets a `403` whose code is `already_authenticated`.
 *
 * On a route `LoadAuthenticatedUserMiddleware` did not run on it throws
 * `AuthNotStartedError`.
 */
export class RequireGuestMiddleware extends Middleware
{
    public static readonly displayName: string = "RequireGuestMiddleware";

    public constructor(
        private readonly lifecycle: AuthLifecycle,
        private readonly homePagePath: string
    )
    {
        super();
    }

    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        if (this.lifecycle.requireStarted(context, "RequireGuestMiddleware").isAuthenticated === false)
        {
            return next();
        }

        if (context.request.wantsHtml())
        {
            return context.redirect.to(this.homePagePath, HttpStatus.SEE_OTHER);
        }

        throw new AlreadyAuthenticatedException();
    }
}
