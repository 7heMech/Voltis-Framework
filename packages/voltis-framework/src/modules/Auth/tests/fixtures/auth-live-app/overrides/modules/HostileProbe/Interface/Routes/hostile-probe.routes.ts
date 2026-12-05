// Composed over `queue-live-app` as `modules/HostileProbe/Interface/Routes/hostile-probe.routes.ts`.
import { Auth } from "@voltis/modules/Auth/Auth";
import { EmailVerification } from "@voltis/modules/Auth/EmailVerification";
import { MagicLinks } from "@voltis/modules/Auth/MagicLinks";
import { AllowWhileImpersonatingMiddleware } from "@voltis/modules/Auth/Middleware/AllowWhileImpersonatingMiddleware";
import { RequireAuthenticatedUserMiddleware } from "@voltis/modules/Auth/Middleware/RequireAuthenticatedUserMiddleware";
import { RequireGuestMiddleware } from "@voltis/modules/Auth/Middleware/RequireGuestMiddleware";
import { RequireVerifiedEmailMiddleware } from "@voltis/modules/Auth/Middleware/RequireVerifiedEmailMiddleware";
import { Passwords } from "@voltis/modules/Auth/Passwords";
import type { AuthUser } from "@voltis/modules/Auth/Types/AuthUser";
import type { RequestEmailChangeInput } from "@voltis/modules/Auth/Types/RequestEmailChangeInput";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { HttpGroup } from "@voltis/modules/Http/Middleware/Types/MiddlewareGroupKey";
import type { Router } from "@voltis/modules/Http/Routing/Router";
import type { RouteContext } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import { TestUsersTable } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";

/**
 * The routes the live suites of hostile requests and of the secrets
 * sweep drive the fixture app through, beside the shared module's own.
 * Each hands auth what the request sent, as an app's route does once it
 * has picked out its fields, except where a suite needs the whole body
 * to reach auth: the change of address route passes it on as it came,
 * to show that extra fields skip nothing.
 */
export function registerHostileProbeRoutes(router: Router): void
{
    router.group({ middleware: [HttpGroup.Web] }, (group) =>
    {
        group.post("/hostile/sign-up", signUpAndSendVerificationCode);
        group.get("/hostile/me", describeSignedInUser);
        group.post("/hostile/password/reset", resetPassword);
        group.post("/hostile/sign-in/link", sendMagicLink);
        group.post("/hostile/sign-in/link/use", signInWithMagicLink);
        group.post("/hostile/users", createUserWithFirstPasswordLink);
        group.get("/reset-password", failOpeningResetPage);
        group.get("/hostile/guest-only", answerReached).middleware(RequireGuestMiddleware);
    });

    router.group({ middleware: [HttpGroup.Web, HttpGroup.Auth] }, (group) =>
    {
        group.get("/hostile/account", answerReached);
        group.get("/hostile/verified-only", answerReached).middleware(RequireVerifiedEmailMiddleware);
        group.post("/hostile/email/verify", verifyEmail);
        group.post("/hostile/email/change", requestEmailChangeWithWholeBody);
        group.post("/hostile/email/change/confirm", confirmEmailChange);
        group.post("/hostile/impersonation", startImpersonating);
        group.post("/hostile/impersonation/stop", stopImpersonating).middleware(AllowWhileImpersonatingMiddleware);
        group.post("/hostile/users/delete", deleteUser);
        group.post("/hostile/explode", failWhileSignedIn);
    });

    // The loader never runs here: the route is in no group, so the
    // auth group's own middleware meets a request auth was not started on.
    router.get("/hostile/no-loader", answerReached).middleware(RequireAuthenticatedUserMiddleware);
}

async function signUpAndSendVerificationCode(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ email: string; password: string; firstName: string; lastName?: string }>();
    const user = await Auth.createUser(TestUsersTable.newUser({
        email: input.email,
        password: input.password,
        firstName: input.firstName,
        lastName: input.lastName ?? null,
    }));
    const signedInUser = await context.auth.establishSession(user);
    const verification = await EmailVerification.send(signedInUser);

    return context.response.json({ id: String(TestUsersTable.rowOf(signedInUser).id), verification: verification.outcome }, 201);
}

function describeSignedInUser(context: RouteContext): HttpResponse
{
    return context.response.json({ user: context.user === null ? null : everyPropertyOf(context.user) });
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

async function createUserWithFirstPasswordLink(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ email: string; firstName: string }>();
    const user = await Auth.createUser(TestUsersTable.newUser({ email: input.email, firstName: input.firstName }));
    const userId = TestUsersTable.rowOf(user).id;
    const firstPasswordLink = await Passwords.sendFirstPasswordLink(userId);

    return context.response.json({ id: String(userId), firstPasswordLink: firstPasswordLink.outcome }, 201);
}

function failOpeningResetPage(): never
{
    throw new Error("The reset page could not be rendered.");
}

function answerReached(context: RouteContext): HttpResponse
{
    return context.response.json({ reached: true });
}

async function verifyEmail(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ code: string }>();

    await EmailVerification.verify(context.auth.userOrFail(), input.code);

    return context.response.noContent();
}

async function requestEmailChangeWithWholeBody(context: RouteContext): Promise<HttpResponse>
{
    const requested = await context.auth.requestEmailChange(await context.request.json<RequestEmailChangeInput>());

    return context.response.json({ outcome: requested.outcome });
}

async function confirmEmailChange(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ code: string }>();
    const user = await context.auth.confirmEmailChange(input.code);

    return context.response.json({ email: TestUsersTable.rowOf(user).email });
}

async function startImpersonating(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ userId: string }>();
    const target = await Auth.findUserOrFail(input.userId);
    const actingAs = await context.auth.impersonate(target, { reason: "support request" });

    return context.response.json({ id: String(TestUsersTable.rowOf(actingAs).id) });
}

async function stopImpersonating(context: RouteContext): Promise<HttpResponse>
{
    await context.auth.stopImpersonating();

    return context.response.noContent();
}

async function deleteUser(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ userId: string }>();

    return context.response.json({ deleted: await Auth.deleteUser(input.userId) });
}

function failWhileSignedIn(): never
{
    throw new Error("The route failed while a user was signed in.");
}

/**
 * Every property a user the framework handed out holds, with each value
 * as JSON can carry it, so a case reads the whole user and not only the
 * fields a resource would pick.
 */
function everyPropertyOf(user: AuthUser): Readonly<Record<string, unknown>>
{
    return Object.fromEntries(Object.entries(user).map(([propertyName, value]) =>
    {
        return [propertyName, typeof value === "bigint" ? value.toString() : value];
    }));
}
