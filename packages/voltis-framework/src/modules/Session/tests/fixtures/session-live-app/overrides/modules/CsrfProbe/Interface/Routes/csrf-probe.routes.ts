// Composed over `live-app` as `modules/CsrfProbe/Interface/Routes/csrf-probe.routes.ts`.
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { Router } from "@voltis/modules/Http/main";
import type { RouteContext } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import { SessionMiddleware, SessionSchema, VerifyCsrfTokenMiddleware } from "@voltis/modules/Session/main";

const CsrfProbeSession = SessionSchema.define("csrfprobe", { note: SessionSchema.value<string>() });

/**
 * The routes the CSRF check's live cases drive, each behind the session
 * and the CSRF check as an app's web group runs them: the token's route,
 * a note kept in the session that is read with a GET, written with a
 * POST and removed with a DELETE or with a POST to a route of its own,
 * and a sign-in that attaches a user to the session and so replaces its
 * token.
 */
export function registerCsrfProbeRoutes(router: Router): void
{
    router.group({ prefix: "/c", middleware: [SessionMiddleware, VerifyCsrfTokenMiddleware] }, (group) =>
    {
        group.get("/csrf-token", makeCsrfToken);
        group.get("/note", readNote);
        group.post("/note", writeNote);
        group.delete("/note", removeNote);
        group.post("/clear", removeNote);
        group.post("/sign-in", attachUserFromHeader);
    });
}

function makeCsrfToken(context: RouteContext): HttpResponse
{
    context.session.csrfToken();

    return context.response.noContent();
}

function readNote(context: RouteContext): HttpResponse
{
    return context.response.json({ note: context.session.get(CsrfProbeSession.note) ?? null });
}

async function writeNote(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ note: string }>();

    context.session.put(CsrfProbeSession.note, input.note);

    return context.response.json({ note: input.note });
}

function removeNote(context: RouteContext): HttpResponse
{
    context.session.forget(CsrfProbeSession.note);

    return context.response.json({ note: null });
}

function attachUserFromHeader(context: RouteContext): HttpResponse
{
    context.session.attachUser(Number(context.request.header("X-User-Id")));

    return context.response.json({ signedIn: true });
}
