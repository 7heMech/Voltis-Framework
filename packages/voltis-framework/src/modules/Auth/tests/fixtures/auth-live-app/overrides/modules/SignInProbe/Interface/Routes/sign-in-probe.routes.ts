// Composed over `queue-live-app` as `modules/SignInProbe/Interface/Routes/sign-in-probe.routes.ts`.
import { Auth } from "@voltis/modules/Auth/Auth";
import { AllowWhileImpersonatingMiddleware } from "@voltis/modules/Auth/Middleware/AllowWhileImpersonatingMiddleware";
import { MagicLinks } from "@voltis/modules/Auth/MagicLinks";
import { RequireVerifiedEmailMiddleware } from "@voltis/modules/Auth/Middleware/RequireVerifiedEmailMiddleware";
import { Passwords } from "@voltis/modules/Auth/Passwords";
import type { AuthUserId } from "@voltis/modules/Auth/Types/AuthUserId";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { HttpGroup } from "@voltis/modules/Http/Middleware/Types/MiddlewareGroupKey";
import type { Router } from "@voltis/modules/Http/Routing/Router";
import type { RouteContext } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import { RequestGates } from "@voltis/modules/Testing/Internal/Async/RequestGates";
import type { SignInProbeWhoAmI } from "@voltis/modules/Testing/Internal/Auth/SignInProbeApp";
import { SignInProbeGates } from "@voltis/modules/Testing/Internal/Auth/SignInProbeGates";
import { TestUsersTable } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";

/**
 * The routes the sign-in live suites drive the fixture app through,
 * beside the shared probe module's: who a request acts as, a write that
 * changes nothing and runs while signed in as another user, for a case
 * about the CSRF check alone, the calls that change the session's user
 * or end its sessions, routes that need a signed-in user and a verified
 * address, and the same calls held at a named gate (`SignInProbeGates`)
 * for a case to race another request against.
 */
export function registerSignInProbeRoutes(router: Router): void
{
    router.group({ middleware: [HttpGroup.Web] }, (group) =>
    {
        group.get("/whoami", answerWhoAmI);
        group.get("/whoami-then-wait", answerWhoAmIOnceOpened);
        group.post("/sign-up-showing-user", signUpShowingUser);
        group.post("/sign-in-then-wait", signInThenWait);
        group.post("/accepts-writes", acceptWrite).middleware(AllowWhileImpersonatingMiddleware);
        group.post("/session/new-id", giveSessionNewId);
        group.post("/password/reset", resetPassword);
        group.post("/magic-link/send", sendMagicLink);
        group.post("/magic-link/use", signInWithMagicLink);
    });

    router.group({ middleware: [HttpGroup.Web, HttpGroup.Auth] }, (group) =>
    {
        group.get("/account", answerWhoAmI);
        group.get("/verified-only", answerWhoAmI).middleware(RequireVerifiedEmailMiddleware);
        group.post("/sign-out-after-wait", signOutOnceOpened);
        group.post("/password/change", changePassword);
        group.post("/password/change-then-wait", changePasswordThenWait);
        group.post("/email-change/request", requestEmailChange);
        group.post("/email-change/confirm", confirmEmailChange);
        group.post("/email-change/confirm-after-wait", confirmEmailChangeOnceOpened);
        group.post("/email-change/confirm-then-wait", confirmEmailChangeThenWait);
        group.post("/impersonation/start", startImpersonating);
    });
}

function whoAmIOf(context: RouteContext): SignInProbeWhoAmI
{
    const user = context.user === null ? null : TestUsersTable.rowOf(context.user);
    const impersonator = context.auth.impersonator === null ? null : TestUsersTable.rowOf(context.auth.impersonator);

    return {
        userId: user === null ? null : String(user.id),
        email: user === null ? null : user.email,
        isAuthenticated: context.auth.isAuthenticated,
        isImpersonating: context.auth.isImpersonating,
        impersonatorEmail: impersonator === null ? null : impersonator.email,
    };
}

function answerWhoAmI(context: RouteContext): HttpResponse
{
    return context.response.json(whoAmIOf(context));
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

function acceptWrite(context: RouteContext): HttpResponse
{
    return context.response.noContent();
}

function giveSessionNewId(context: RouteContext): HttpResponse
{
    context.session.regenerate();

    return context.response.noContent();
}

async function resetPassword(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ token: string; password: string }>();

    await Passwords.reset({ token: input.token, password: input.password });

    return context.response.noContent();
}

async function sendMagicLink(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ email: string }>();

    await MagicLinks.send(input.email);

    return context.response.noContent();
}

async function signInWithMagicLink(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ token: string }>();
    const user = await context.auth.authenticateWithMagicLink(input.token);

    return context.response.json({ id: String(TestUsersTable.rowOf(user).id) });
}

async function signOutOnceOpened(context: RouteContext): Promise<HttpResponse>
{
    await RequestGates.waitAt(SignInProbeGates.BeforeSignOut);
    await context.auth.invalidateSession();

    return context.response.noContent();
}

async function changePassword(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ currentPassword: string; password: string }>();

    await context.auth.changePassword({ currentPassword: input.currentPassword, password: input.password });

    return context.response.noContent();
}

async function changePasswordThenWait(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ currentPassword: string; password: string }>();

    await context.auth.changePassword({ currentPassword: input.currentPassword, password: input.password });
    await RequestGates.waitAt(SignInProbeGates.AfterPasswordChange);

    return context.response.noContent();
}

async function requestEmailChange(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ email: string; currentPassword: string }>();
    const report = await context.auth.requestEmailChange({ email: input.email, currentPassword: input.currentPassword });

    return context.response.json({ outcome: report.outcome });
}

async function confirmEmailChange(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ code: string }>();
    const user = await context.auth.confirmEmailChange(input.code);

    return context.response.json({ email: TestUsersTable.rowOf(user).email });
}

async function confirmEmailChangeOnceOpened(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ code: string }>();

    await RequestGates.waitAt(SignInProbeGates.BeforeEmailChangeConfirmation);

    const user = await context.auth.confirmEmailChange(input.code);

    return context.response.json({ email: TestUsersTable.rowOf(user).email });
}

async function confirmEmailChangeThenWait(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ code: string }>();
    const user = await context.auth.confirmEmailChange(input.code);

    await RequestGates.waitAt(SignInProbeGates.AfterEmailChangeConfirmation);

    return context.response.json({ email: TestUsersTable.rowOf(user).email });
}

async function startImpersonating(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ userId: AuthUserId }>();

    await context.auth.impersonate(await Auth.findUserOrFail(input.userId));

    return context.response.noContent();
}
