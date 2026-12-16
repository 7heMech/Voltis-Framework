// Composed over `queue-live-app` as `modules/SignInProbe/Interface/Routes/sign-in-probe.routes.ts`.
import { Auth } from "#voltis/modules/Auth/Auth";
import type { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import { HttpGroup } from "#voltis/modules/Http/Middleware/Types/MiddlewareGroupKey";
import type { Router } from "#voltis/modules/Http/Routing/Router";
import type { RouteContext } from "#voltis/modules/Http/Routing/Types/RouteHandler";
import { RequestGates } from "#voltis/modules/Testing/Internal/Async/RequestGates";
import { SignInProbeGates } from "#voltis/modules/Testing/Internal/Auth/SignInProbeGates";
import { TestUsersTable } from "#voltis/modules/Testing/Internal/Auth/TestUsersTable";
import { answeredUserOf, whoAmIOf } from "../../../AuthProbe/Interface/Routes/auth-probe.routes";

/**
 * The routes the sign-in live suites drive the fixture app through
 * beside the shared `AuthProbe` module's, which are the suites' own:
 *
 * - AuthProbe's calls that sign a user in or out, change a password or
 *   confirm a new address, each held at a named gate
 *   (`SignInProbeGates`) for a case to race another request against,
 *   and a read of who the request acts as, held at its own gate once
 *   the loader has read its session. Each answers as the AuthProbe
 *   route it holds does: the read through AuthProbe's `whoAmIOf()`,
 *   and a confirmation through its `answeredUserOf()`;
 * - a sign-up that answers the whole user objects auth handed back, for
 *   a case that reads what they hold;
 * - a request that gives the session a new ID and does nothing else,
 *   for a race against a sign-out.
 *
 * The import of AuthProbe's routes names the AuthProbe folder from
 * three levels up, so it resolves both where the file is kept and
 * where it is composed.
 */
export function registerSignInProbeRoutes(router: Router): void
{
    router.group({ middleware: [HttpGroup.Web] }, (group) =>
    {
        group.get("/whoami-then-wait", answerWhoAmIOnceOpened);
        group.post("/sign-up-showing-user", signUpShowingUser);
        group.post("/sign-in-then-wait", signInThenWait);
        group.post("/session/new-id", giveSessionNewId);
    });

    router.group({ middleware: [HttpGroup.Web, HttpGroup.Auth] }, (group) =>
    {
        group.post("/sign-out-after-wait", signOutOnceOpened);
        group.post("/password/change-then-wait", changePasswordThenWait);
        group.post("/email/change/confirm-after-wait", confirmEmailChangeOnceOpened);
        group.post("/email/change/confirm-then-wait", confirmEmailChangeThenWait);
    });
}

async function answerWhoAmIOnceOpened(context: RouteContext): Promise<HttpResponse>
{
    await RequestGates.waitAt(SignInProbeGates.RacingRequest);

    return context.response.json(whoAmIOf(context));
}

async function signUpShowingUser(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ email: string; password: string; firstName: string }>();
    const createdUser = await Auth.createUser(TestUsersTable.newUser({
        email: input.email,
        password: input.password,
        firstName: input.firstName,
    }));
    const signedInUser = await context.auth.establishSession(createdUser);

    return context.response.json({ createdUser: createdUser, signedInUser: signedInUser }, 201);
}

async function signInThenWait(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ email: string; password: string }>();
    const user = await context.auth.authenticate({ email: input.email, password: input.password });

    await RequestGates.waitAt(SignInProbeGates.AfterSignIn);

    return context.response.json({ id: String(TestUsersTable.rowOf(user).id) });
}

function giveSessionNewId(context: RouteContext): HttpResponse
{
    context.session.regenerate();

    return context.response.noContent();
}

async function signOutOnceOpened(context: RouteContext): Promise<HttpResponse>
{
    await RequestGates.waitAt(SignInProbeGates.BeforeSignOut);
    await context.auth.invalidateSession();

    return context.response.noContent();
}

async function changePasswordThenWait(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ currentPassword: string; password: string }>();

    await context.auth.changePassword({ currentPassword: input.currentPassword, password: input.password });
    await RequestGates.waitAt(SignInProbeGates.AfterPasswordChange);

    return context.response.noContent();
}

async function confirmEmailChangeOnceOpened(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ code: string }>();

    await RequestGates.waitAt(SignInProbeGates.BeforeEmailChangeConfirmation);

    return context.response.json(answeredUserOf(await context.auth.confirmEmailChange(input.code)));
}

async function confirmEmailChangeThenWait(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ code: string }>();
    const user = await context.auth.confirmEmailChange(input.code);

    await RequestGates.waitAt(SignInProbeGates.AfterEmailChangeConfirmation);

    return context.response.json(answeredUserOf(user));
}
