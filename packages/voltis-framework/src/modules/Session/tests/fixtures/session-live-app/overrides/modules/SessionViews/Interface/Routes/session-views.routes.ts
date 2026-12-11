// Composed over `live-app` as `modules/SessionViews/Interface/Routes/session-views.routes.ts`.
import { HttpStatus } from "#voltis/modules/Http/main";
import type { Router } from "#voltis/modules/Http/main";
import { SessionMiddleware } from "#voltis/modules/Session/main";
import { EventFormRequest } from "../Requests/EventFormRequest";
import { EventFormView } from "../Views/EventFormView";
import { PlainPageView } from "../Views/PlainPageView";
import { ShellView } from "../Views/ShellView";

// Pages and a JSON route inside one session group, which has no prefix so
// it can hold the fallback route: a form, a page with nothing of the
// session in it, a declared page and the fallback, each loading the
// front end's shell, and a route that checks the CSRF token a page's
// scripts send back.
export function registerSessionViewsRoutes(router: Router): void
{
    router.group({ middleware: [SessionMiddleware] }, (group) =>
    {
        group.get("/v/form", (context) => context.response.view(EventFormView));

        group.post("/v/form", async (context) =>
        {
            const input = await context.request.validate(EventFormRequest);

            return context.response.json({ saved: input.title });
        });

        group.get("/v/plain", (context) => context.response.view(PlainPageView));

        group.get("/v/page", (context) => context.response.view(ShellView));

        group.post("/v/check", (context) =>
        {
            const isAccepted = context.session.verifyCsrfToken(context.request.header("X-CSRF-Token"));

            return context.response.json({ accepted: isAccepted }, isAccepted ? HttpStatus.OK : HttpStatus.FORBIDDEN);
        });

        group.fallback((context) => context.response.view(ShellView, HttpStatus.NOT_FOUND));
    });
}
