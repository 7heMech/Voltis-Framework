import type { AuthLifecycle } from "@voltis/modules/Auth/AuthLifecycle";
import { ImpersonationActiveException } from "@voltis/modules/Auth/Exceptions/ImpersonationActiveException";
import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { Middleware } from "@voltis/modules/Http/Middleware/Middleware";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";

/**
 * Keeps a route out of reach of a user who is signed in as another
 * user, in either mode and for every method: a page that shows secrets,
 * or a route that deletes the account.
 *
 *     router.get('/account/recovery-codes', AccountController.recoveryCodes)
 *         .middleware(RefuseWhileImpersonatingMiddleware);
 *
 * Such a request gets a `403` whose code is `impersonating`. On a
 * route `LoadAuthenticatedUserMiddleware` did not run on it throws
 * `AuthNotStartedError`.
 */
export class RefuseWhileImpersonatingMiddleware extends Middleware
{
    public static readonly displayName: string = "RefuseWhileImpersonatingMiddleware";

    public constructor(private readonly lifecycle: AuthLifecycle)
    {
        super();
    }

    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        if (this.lifecycle.requireStarted(context, "RefuseWhileImpersonatingMiddleware").isImpersonating)
        {
            throw new ImpersonationActiveException();
        }

        return next();
    }
}
