// Composed over `queue-live-app` as `modules/HostileProbe/Interface/Routes/hostile-probe.routes.ts`.
import { Auth } from "@voltis/modules/Auth/Auth";
import { EmailVerification } from "@voltis/modules/Auth/EmailVerification";
import { RequireAuthenticatedUserMiddleware } from "@voltis/modules/Auth/Middleware/RequireAuthenticatedUserMiddleware";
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
 * sweep drive the fixture app through, beside the shared `AuthProbe`
 * module's, which route every plain call of auth. These are the suites'
 * own:
 *
 * - a sign-up that takes a last name, signs the user in and mails a
 *   verification code, for a case that sends a hostile name, and an
 *   account made with no password and mailed its first-password link:
 *   each makes the user and mails them in one request, which the sweep
 *   runs as one step;
 * - the signed-in user read whole, every property auth handed out, so
 *   a sweep sees what a route could leak;
 * - a request for a change of address that hands auth the whole body as
 *   it came, to show that extra fields skip nothing;
 * - the reset page, failing as it opens, a route that fails while a
 *   user is signed in, and a route in no group, which the loader never
 *   runs on.
 */
export function registerHostileProbeRoutes(router: Router): void
{
    router.group({ middleware: [HttpGroup.Web] }, (group) =>
    {
        group.post("/hostile/sign-up", signUpAndSendVerificationCode);
        group.get("/hostile/me", describeSignedInUser);
        group.post("/hostile/users", createUserWithFirstPasswordLink);
        group.get("/reset-password", failOpeningResetPage);
    });

    router.group({ middleware: [HttpGroup.Web, HttpGroup.Auth] }, (group) =>
    {
        group.post("/hostile/email/change", requestEmailChangeWithWholeBody);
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

async function requestEmailChangeWithWholeBody(context: RouteContext): Promise<HttpResponse>
{
    const requested = await context.auth.requestEmailChange(await context.request.json<RequestEmailChangeInput>());

    return context.response.json({ outcome: requested.outcome });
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
