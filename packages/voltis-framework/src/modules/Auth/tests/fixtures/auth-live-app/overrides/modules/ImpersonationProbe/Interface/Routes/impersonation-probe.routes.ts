// Composed over `queue-live-app` as `modules/ImpersonationProbe/Interface/Routes/impersonation-probe.routes.ts`.
import { Auth } from "@voltis/modules/Auth/Auth";
import { AllowWhileImpersonatingMiddleware } from "@voltis/modules/Auth/Middleware/AllowWhileImpersonatingMiddleware";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { HttpGroup } from "@voltis/modules/Http/Middleware/Types/MiddlewareGroupKey";
import type { Router } from "@voltis/modules/Http/Routing/Router";
import type { RouteContext } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import { log } from "@voltis/modules/Logging/Helpers/log";
import type { SessionManager } from "@voltis/modules/Session/SessionManager";
import { TestUsersTable } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";
import { answeredUserOf } from "../../../AuthProbe/Interface/Routes/auth-probe.routes";
import { RequireAdminMiddleware } from "../Middleware/RequireAdminMiddleware";

/** The route a user id is read from. */
type UserIdParameters = { readonly userId: string };

/**
 * The routes the live cases about signing in as another user, open
 * streams and the browser client drive the fixture app through, beside
 * the shared `AuthProbe` module's, which start and stop signing in as
 * another user, change or reset a password, need a verified address and
 * read who a request acts as. These are the cases' own:
 *
 * - a route that changes the signed-in user's own address, for every
 *   method that writes, so a case tries read-only mode with each, and a
 *   note route whose `POST` is marked to run in read-only mode and
 *   whose `DELETE` is not, so a `POST` spoofed as a `DELETE` is judged
 *   as the route it is handled by;
 * - an admin-only route, behind the app's own `RequireAdminMiddleware`;
 * - an event stream that says who it was opened as and logs a record as
 *   it is torn down;
 * - an operator's two routes, outside the web group, which revoke a
 *   user's sessions and delete a user, as another server process of the
 *   app, or a console command, would.
 *
 * A user is answered as AuthProbe's routes answer one
 * (`answeredUserOf()`), whose folder the import names from three levels
 * up, so it resolves both where the file is kept and where it is
 * composed.
 */
export function registerImpersonationProbeRoutes(router: Router, sessionManager: SessionManager): void
{
    router.group({ middleware: [HttpGroup.Web, HttpGroup.Auth] }, (group) =>
    {
        group.post("/account/email", changeOwnEmail);
        group.put("/account/email", changeOwnEmail);
        group.patch("/account/email", changeOwnEmail);
        group.delete("/account/email", changeOwnEmail);
        group.post("/notes", recordNote).middleware(AllowWhileImpersonatingMiddleware);
        group.delete("/notes", deleteNotes);
        group.get("/admin/users", showAdminPanel).middleware(RequireAdminMiddleware);
        group.get("/stream", streamWhoIsSignedIn);
    });

    // The users table's key is a bigint, which the session's store and
    // auth's calls take as a number, so the id in the path is read as one.
    router.post("/operator/users/:userId/sessions/revoke", async (context: RouteContext<UserIdParameters>) =>
    {
        const revokedCount = await sessionManager.revokeAllForUser(Number(context.request.params.userId));

        return context.response.json({ revoked: revokedCount });
    });

    router.post("/operator/users/:userId/delete", async (context: RouteContext<UserIdParameters>) =>
    {
        const isDeleted = await Auth.deleteUser(Number(context.request.params.userId));

        return context.response.json({ deleted: isDeleted });
    });
}

async function changeOwnEmail(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ email: string }>();
    const changed = await Auth.changeEmail(TestUsersTable.rowOf(context.auth.userOrFail()).id, input.email);

    return context.response.json({ user: answeredUserOf(changed) });
}

function recordNote(context: RouteContext): HttpResponse
{
    return context.response.json({ ranAs: answeredUserOf(context.user) });
}

function deleteNotes(context: RouteContext): HttpResponse
{
    return context.response.json({ ranAs: answeredUserOf(context.user) });
}

function showAdminPanel(context: RouteContext): HttpResponse
{
    return context.response.json({ ranAs: answeredUserOf(context.user) });
}

/**
 * An event stream that first says who it was opened as, then stays
 * open until the server ends it, and logs a record carrying the
 * `marker` its address names as it is torn down, so a case reads which
 * request's ids the teardown ran under.
 */
function streamWhoIsSignedIn(context: RouteContext): HttpResponse
{
    const marker = context.request.query.get("marker");
    const openedAs = answeredUserOf(context.user);
    const openedBehind = answeredUserOf(context.auth.impersonator);

    return context.response.eventStream(async (stream) =>
    {
        await stream.send({ user: openedAs, impersonator: openedBehind }, { event: "who" });
        await new Promise<void>((resolveWhenEnded) =>
        {
            if (stream.signal.aborted)
            {
                resolveWhenEnded();

                return;
            }

            stream.signal.addEventListener("abort", () => resolveWhenEnded(), { once: true });
        });

        log().channel("app").info("A probe stream was torn down.", { marker: typeof marker === "string" ? marker : null });
    }, { heartbeatIntervalMs: 0 });
}
