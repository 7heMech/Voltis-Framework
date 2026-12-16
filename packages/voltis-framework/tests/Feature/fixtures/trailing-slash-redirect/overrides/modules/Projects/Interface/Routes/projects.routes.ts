// Composed over `minimal-app` as `modules/Projects/Interface/Routes/projects.routes.ts`.
import type { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import type { Router } from "#voltis/modules/Http/Routing/Router";
import type { RouteContext } from "#voltis/modules/Http/Routing/Types/RouteHandler";

/**
 * A route whose first two segments are parameters, and a greedy route
 * under the root that answers whatever else is asked for. Each answers
 * with the parameters it was given, so a case can tell which one ran.
 */
export function registerProjectsRoutes(router: Router): void
{
    router.get("/:owner/:project", answerWithParameters);
    router.get("/**", answerWithParameters);
}

function answerWithParameters(context: RouteContext): HttpResponse
{
    return context.response.json({ parameters: context.request.params });
}
