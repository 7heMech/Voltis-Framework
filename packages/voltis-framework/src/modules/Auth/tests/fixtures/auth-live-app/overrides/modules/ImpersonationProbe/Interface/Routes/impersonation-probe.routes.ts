// Composed over `queue-live-app` as `modules/ImpersonationProbe/Interface/Routes/impersonation-probe.routes.ts`.
import { Auth } from "@voltis/modules/Auth/Auth";
import { AllowWhileImpersonatingMiddleware } from "@voltis/modules/Auth/Middleware/AllowWhileImpersonatingMiddleware";
import { RequireVerifiedEmailMiddleware } from "@voltis/modules/Auth/Middleware/RequireVerifiedEmailMiddleware";
import { Passwords } from "@voltis/modules/Auth/Passwords";
import type { AuthUser } from "@voltis/modules/Auth/Types/AuthUser";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { HttpGroup } from "@voltis/modules/Http/Middleware/Types/MiddlewareGroupKey";
import type { Router } from "@voltis/modules/Http/Routing/Router";
import type { RouteContext } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import { log } from "@voltis/modules/Logging/Helpers/log";
import type { SessionManager } from "@voltis/modules/Session/SessionManager";
import { TestUsersTable } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";
import { RequireAdminMiddleware } from "../Middleware/RequireAdminMiddleware";

/** A user as the fixture's routes answer one: the id and the address, nothing else. */
type AnsweredUser = { readonly id: string; readonly email: string };

/** The route a user id is read from. */
type UserIdParameters = { readonly userId: string };

/**
 * The routes the live cases about signing in as another user, open
 * streams and the browser client drive the fixture app through, beside
 * the shared module's sign-up, sign-in and sign-out:
 *
 * - who the request acts as, and who is behind them (`/whoami`);
 * - signing in as another user and stopping, the stop marked to run in
 *   read-only mode, as a kit's own is;
 * - a route that changes the signed-in user's own address, for every
 *   method that writes, and a note route whose `POST` is marked to run
 *   in read-only mode and whose `DELETE` is not;
 * - an admin-only route, behind the app's own `RequireAdminMiddleware`;
 * - an event stream that says who it was opened as and logs a record as
 *   it is torn down, a change of password, a reset by a link's token,
 *   and a route that needs a verified address;
 * - an operator's two routes, outside the web group, which revoke a
 *   user's sessions and delete a user, as another server process of the
 *   app, or a console command, would.
 */
export function registerImpersonationProbeRoutes(router: Router, sessionManager: SessionManager): void
{
    router.group({ middleware: [HttpGroup.Web] }, (group) =>
    {
        group.get("/whoami", showWhoIsSignedIn);
        group.post("/password/reset", resetPassword);
    });

    router.group({ middleware: [HttpGroup.Web, HttpGroup.Auth] }, (group) =>
    {
        group.post("/impersonate", impersonate);
        group.post("/impersonation/stop", stopImpersonating).middleware(AllowWhileImpersonatingMiddleware);
        group.post("/account/email", changeOwnEmail);
        group.put("/account/email", changeOwnEmail);
        group.patch("/account/email", changeOwnEmail);
        group.delete("/account/email", changeOwnEmail);
        group.post("/notes", recordNote).middleware(AllowWhileImpersonatingMiddleware);
        group.delete("/notes", deleteNotes);
        group.get("/admin/users", showAdminPanel).middleware(RequireAdminMiddleware);
        group.get("/stream", streamWhoIsSignedIn);
        group.post("/password/change", changePassword);
        group.get("/verified-only", showVerifiedOnlyPage).middleware(RequireVerifiedEmailMiddleware);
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

function answeredUser(user: AuthUser | null): AnsweredUser | null
{
    if (user === null)
    {
        return null;
    }

    const row = TestUsersTable.rowOf(user);

    return { id: String(row.id), email: row.email };
}

function showWhoIsSignedIn(context: RouteContext): HttpResponse
{
    return context.response.json({
        user: answeredUser(context.user),
        impersonator: answeredUser(context.auth.impersonator),
        isImpersonating: context.auth.isImpersonating,
    });
}

async function impersonate(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ userId: string }>();
    const target = await context.auth.impersonate(await Auth.findUserOrFail(input.userId));

    return context.response.json({ user: answeredUser(target) });
}

async function stopImpersonating(context: RouteContext): Promise<HttpResponse>
{
    await context.auth.stopImpersonating();

    return context.response.noContent();
}

async function changeOwnEmail(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ email: string }>();
    const changed = await Auth.changeEmail(TestUsersTable.rowOf(context.auth.userOrFail()).id, input.email);

    return context.response.json({ user: answeredUser(changed) });
}

function recordNote(context: RouteContext): HttpResponse
{
    return context.response.json({ ranAs: answeredUser(context.user) });
}

function deleteNotes(context: RouteContext): HttpResponse
{
    return context.response.json({ ranAs: answeredUser(context.user) });
}

function showAdminPanel(context: RouteContext): HttpResponse
{
    return context.response.json({ ranAs: answeredUser(context.user) });
}

function showVerifiedOnlyPage(context: RouteContext): HttpResponse
{
    return context.response.json({ ranAs: answeredUser(context.user) });
}

async function changePassword(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ currentPassword: string; password: string }>();

    await context.auth.changePassword({ currentPassword: input.currentPassword, password: input.password });

    return context.response.noContent();
}

async function resetPassword(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ token: string; password: string }>();

    await Passwords.reset({ token: input.token, password: input.password });

    return context.response.noContent();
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
    const openedAs = answeredUser(context.user);
    const openedBehind = answeredUser(context.auth.impersonator);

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
