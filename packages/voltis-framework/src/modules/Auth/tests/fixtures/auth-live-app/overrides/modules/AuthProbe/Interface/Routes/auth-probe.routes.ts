// Composed over `queue-live-app` as `modules/AuthProbe/Interface/Routes/auth-probe.routes.ts`.
import { Auth } from "@voltis/modules/Auth/Auth";
import { Passwords } from "@voltis/modules/Auth/Passwords";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { HttpGroup } from "@voltis/modules/Http/Middleware/Types/MiddlewareGroupKey";
import type { Router } from "@voltis/modules/Http/Routing/Router";
import type { RouteContext } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import { TestUsersTable } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";

/**
 * The routes live cases drive the fixture app through, each in the
 * shape of the starter kit's own: the CSRF token's route, sign-up,
 * sign-in, sign-out, the signed-in user, and a request for a reset
 * link.
 */
export function registerAuthProbeRoutes(router: Router): void
{
    router.group({ middleware: [HttpGroup.Web] }, (group) =>
    {
        group.get("/csrf-token", makeCsrfToken);
        group.post("/sign-up", signUp);
        group.post("/sign-in", signIn);
        group.post("/password/forgot", sendResetLink);
        group.get("/me", showSignedInUser);
    });

    router.group({ middleware: [HttpGroup.Web, HttpGroup.Auth] }, (group) =>
    {
        group.post("/sign-out", signOut);
    });
}

function makeCsrfToken(context: RouteContext): HttpResponse
{
    context.session.csrfToken();

    return context.response.noContent();
}

async function signUp(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ email: string; password: string; firstName: string }>();
    const user = await Auth.createUser(TestUsersTable.newUser({
        email: input.email,
        password: input.password,
        firstName: input.firstName,
    }));

    await context.auth.establishSession(user);

    return context.response.json({ id: String(TestUsersTable.rowOf(user).id) }, 201);
}

async function signIn(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ email: string; password: string }>();
    const user = await context.auth.authenticate({ email: input.email, password: input.password });

    return context.response.json({ id: String(TestUsersTable.rowOf(user).id) });
}

async function signOut(context: RouteContext): Promise<HttpResponse>
{
    await context.auth.invalidateSession();

    return context.response.noContent();
}

async function sendResetLink(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ email: string }>();

    await Passwords.sendResetLink(input.email);

    return context.response.noContent();
}

function showSignedInUser(context: RouteContext): HttpResponse
{
    const user = context.user === null ? null : TestUsersTable.rowOf(context.user);

    return context.response.json({ user: user === null ? null : { id: String(user.id), email: user.email } });
}
