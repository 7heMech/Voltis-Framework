import { Auth } from 'voltis/auth';
import { Context, Controller, HttpResponse, bindController } from 'voltis/http';
import { StartImpersonationRequest } from '@modules/Users/Interface/Requests/StartImpersonationRequest';

/**
 * Signing an admin in as another user, for support: the app exactly as
 * that user sees it. Who may do it to whom is the rule UsersModule
 * gives Auth.configure(), which the framework asks here and again on
 * every request while it lasts.
 *
 * While it lasts, `context.user` is the other user on every route, and
 * the framework refuses any request that would change something,
 * unless its route carries AllowWhileImpersonatingMiddleware. It ends by itself after the time
 * `auth.impersonation.maxDuration` sets.
 */
export class ImpersonationControllerDefinition extends Controller
{
    public static readonly displayName: string = 'ImpersonationController';

    /**
     * Starts it. The route is behind RequireAdminMiddleware, and the
     * framework's rule check is what decides: a user the rule does not
     * allow is answered with a 403.
     */
    public async start(context: Context): Promise<HttpResponse>
    {
        const input = await context.request.validate(StartImpersonationRequest);
        const user = await Auth.findUserOrFail(input.userId);

        await context.auth.impersonate(user, { reason: input.reason });

        return context.response.noContent();
    }

    /**
     * Stops it, and the admin is back in their own account. Its route
     * carries AllowWhileImpersonatingMiddleware, since this POST
     * must run in read-only mode. A request from a user who is not
     * signed in as another user has nothing to stop, and is answered
     * the same.
     */
    public async stop(context: Context): Promise<HttpResponse>
    {
        if (context.auth.isImpersonating)
        {
            await context.auth.stopImpersonating();
        }

        return context.response.noContent();
    }
}

export const ImpersonationController = bindController(ImpersonationControllerDefinition);
