// Composed over `minimal-app` as `modules/LateConfigure/Interface/Routes/late-configure.routes.ts`.
import { Auth } from "#voltis/modules/Auth/Auth";
import type { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import type { Router } from "#voltis/modules/Http/Routing/Router";
import type { RouteContext } from "#voltis/modules/Http/Routing/Types/RouteHandler";
import { ConfigureAttempt } from "../../Application/Services/ConfigureAttempt";
import { TimerConfigureCall } from "../../Application/Services/TimerConfigureCall";

/**
 * The routes, in no group, since an app that never configured auth can
 * have no route that loads the signed-in user:
 *
 * - `GET /late-configure/from-a-request` calls `Auth.configure()` in its
 *   handler and answers how the call ended;
 * - `GET /late-configure/from-a-timer` releases the call the timer armed
 *   at boot and answers how that call ended;
 * - `GET /late-configure/user-lookup` looks a user up through `Auth`,
 *   and answers the error the lookup was refused with, if any, which
 *   shows whether a users table was taken.
 */
export function registerLateConfigureRoutes(router: Router): void
{
    router.get("/late-configure/from-a-request", configureFromTheRequest);
    router.get("/late-configure/from-a-timer", releaseTheTimersCall);
    router.get("/late-configure/user-lookup", lookUpAUser);
}

function configureFromTheRequest(context: RouteContext): HttpResponse
{
    return context.response.json(ConfigureAttempt.make());
}

async function releaseTheTimersCall(context: RouteContext): Promise<HttpResponse>
{
    return context.response.json(await TimerConfigureCall.releaseAndReport());
}

async function lookUpAUser(context: RouteContext): Promise<HttpResponse>
{
    try
    {
        await Auth.findUser(1);

        return context.response.json({ outcome: "answered" });
    }
    catch (refusal)
    {
        return context.response.json({ outcome: "refused", refusal: refusal instanceof Error ? refusal.name : String(refusal) });
    }
}
