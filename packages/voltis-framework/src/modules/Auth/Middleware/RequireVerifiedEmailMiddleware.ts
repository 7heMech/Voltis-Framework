import type { AuthLifecycle } from "#voltis/modules/Auth/AuthLifecycle";
import { EmailUnverifiedException } from "#voltis/modules/Auth/Exceptions/EmailUnverifiedException";
import type { GuestRefusal } from "#voltis/modules/Auth/Internal/GuestRefusal";
import type { Context } from "#voltis/modules/Http/Context";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import type { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import { Middleware } from "#voltis/modules/Http/Middleware/Middleware";
import type { MiddlewareNext } from "#voltis/modules/Http/Middleware/Types/MiddlewareNext";

/**
 * Keeps a route to signed-in users whose email address is verified:
 *
 *     router.get('/data/billing', BillingController.show).middleware(RequireVerifiedEmailMiddleware);
 *
 * A signed-in browser whose address is not verified is sent to
 * `auth.pages.verifyEmail`, and a script gets a `403` whose code is
 * `email_unverified`. A guest is answered as
 * `RequireAuthenticatedUserMiddleware` answers one.
 *
 * On a route `LoadAuthenticatedUserMiddleware` did not run on it throws
 * `AuthNotStartedError`.
 */
export class RequireVerifiedEmailMiddleware extends Middleware
{
    public static readonly displayName: string = "RequireVerifiedEmailMiddleware";

    public constructor(
        private readonly lifecycle: AuthLifecycle,
        private readonly guestRefusal: GuestRefusal,
        private readonly verifyEmailPagePath: string
    )
    {
        super();
    }

    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        const user = this.lifecycle.requireStarted(context, "RequireVerifiedEmailMiddleware").user;

        if (user === null)
        {
            return this.guestRefusal.refuse(context);
        }

        // Read by name: a user's type is the app's own, which the
        // framework's code cannot see.
        if (Reflect.get(user, "emailVerifiedAt") !== null)
        {
            return next();
        }

        if (context.request.wantsHtml())
        {
            return context.redirect.to(this.verifyEmailPagePath, HttpStatus.SEE_OTHER);
        }

        throw new EmailUnverifiedException();
    }
}
