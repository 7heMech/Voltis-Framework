// Composed over `minimal-app` as `modules/Accounts/Interface/Routes/accounts.routes.ts`.
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { HttpGroup } from "@voltis/modules/Http/Middleware/Types/MiddlewareGroupKey";
import type { Router } from "@voltis/modules/Http/Routing/Router";
import type { RouteContext } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import { HandlerRuns } from "../../Application/Services/HandlerRuns";

/** What a page every visitor sees declares of itself: any cache, a shared one included, may keep it for a minute. */
const SHAREABLE_CACHE_CONTROL = "public, max-age=60";

/**
 * The routes, each in the groups an app would put it in:
 *
 * - the web group: `POST /profile`, which a page posts to, and
 *   `GET /catalogue`, which declares itself cacheable by shared caches;
 * - the web group and the auth group: `GET /account`, which needs a
 *   signed-in user;
 * - the auth group alone, with the web group forgotten:
 *   `GET /account-without-web-group`;
 * - no group: `GET /catalogue-outside-web-group`, the same declaration as
 *   `/catalogue`, and `GET /handler-runs`, which answers the paths whose
 *   handler ran.
 */
export function registerAccountsRoutes(router: Router): void
{
    router.group({ middleware: [HttpGroup.Web] }, (group) =>
    {
        group.post("/profile", saveProfile);
        group.get("/catalogue", showCatalogue);
    });

    router.group({ middleware: [HttpGroup.Web, HttpGroup.Auth] }, (group) =>
    {
        group.get("/account", showAccount);
    });

    router.group({ middleware: [HttpGroup.Auth] }, (group) =>
    {
        group.get("/account-without-web-group", showAccount);
    });

    router.get("/catalogue-outside-web-group", showCatalogue);
    router.get("/handler-runs", answerHandlerRuns);
}

function saveProfile(context: RouteContext): HttpResponse
{
    HandlerRuns.note(context.request.path);

    return context.response.json({ saved: true });
}

function showAccount(context: RouteContext): HttpResponse
{
    HandlerRuns.note(context.request.path);

    return context.response.json({ account: "shown" });
}

function showCatalogue(context: RouteContext): HttpResponse
{
    HandlerRuns.note(context.request.path);

    return context.response.setHeader("Cache-Control", SHAREABLE_CACHE_CONTROL).json({ catalogue: [] });
}

function answerHandlerRuns(context: RouteContext): HttpResponse
{
    return context.response.json({ ranFor: HandlerRuns.list() });
}
