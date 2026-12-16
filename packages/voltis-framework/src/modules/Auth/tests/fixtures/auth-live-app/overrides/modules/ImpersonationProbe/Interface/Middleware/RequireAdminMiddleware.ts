// Composed over `queue-live-app` as `modules/ImpersonationProbe/Interface/Middleware/RequireAdminMiddleware.ts`.
import type { Context } from "#voltis/modules/Http/Context";
import { ForbiddenException } from "#voltis/modules/Http/Exceptions/ForbiddenException";
import type { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import { Middleware } from "#voltis/modules/Http/Middleware/Middleware";
import type { MiddlewareNext } from "#voltis/modules/Http/Middleware/Types/MiddlewareNext";
import { AdminRole } from "../../Domain/AdminRole";

/**
 * The fixture app's own admin check, in the shape of the example app's:
 * the framework has no roles, so an app guards an admin-only route
 * itself. It reads the user the request acts as, `context.auth`'s user,
 * which while an admin is signed in as another user is that other user.
 * The live cases need it to show what an admin can still reach while
 * signed in as someone who is not one.
 */
export class RequireAdminMiddleware extends Middleware
{
    public static readonly displayName: string = "RequireAdminMiddleware";

    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        if (AdminRole.isHeldBy(context.auth.userOrFail()) === false)
        {
            throw new ForbiddenException("Only an admin can do this.");
        }

        return next();
    }
}
