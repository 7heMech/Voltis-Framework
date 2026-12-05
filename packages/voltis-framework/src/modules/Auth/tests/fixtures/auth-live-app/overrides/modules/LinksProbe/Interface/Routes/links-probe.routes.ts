// Composed over `queue-live-app` as `modules/LinksProbe/Interface/Routes/links-probe.routes.ts`.
import { Auth } from "@voltis/modules/Auth/Auth";
import { EmailVerification } from "@voltis/modules/Auth/EmailVerification";
import { MagicLinks } from "@voltis/modules/Auth/MagicLinks";
import { Passwords } from "@voltis/modules/Auth/Passwords";
import type { AuthUserId } from "@voltis/modules/Auth/Types/AuthUserId";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { HttpGroup } from "@voltis/modules/Http/Middleware/Types/MiddlewareGroupKey";
import type { Router } from "@voltis/modules/Http/Routing/Router";
import type { RouteContext } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import { TestUsersTable } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";

/**
 * The routes the live cases of the mailed links, the verification codes
 * and the change of email address drive the fixture app through. Each
 * calls one framework method and answers what it answered, in the shape
 * of the starter kit's own routes: a guest's routes for the links, and
 * the signed-in user's for the codes and the change of address. One
 * more, `/links/users`, makes a user as an app's own code does: with or
 * without a password, with the address verified or not, and signed in
 * on the calling session when asked.
 */
export function registerLinksProbeRoutes(router: Router): void
{
    router.group({ middleware: [HttpGroup.Web] }, (group) =>
    {
        group.post("/links/users", createUser);
        group.post("/links/first-password", sendFirstPasswordLink);
        group.post("/links/password/reset", resetPassword);
        group.post("/links/magic-link", sendMagicLink);
        group.post("/links/magic-link/use", signInWithMagicLink);
    });

    router.group({ middleware: [HttpGroup.Web, HttpGroup.Auth] }, (group) =>
    {
        group.post("/codes/send", sendVerificationCode);
        group.post("/codes/verify", verifyEmailAddress);
        group.get("/codes/status", showVerificationCodeStatus);
        group.get("/email/change", showPendingEmailChange);
        group.post("/email/change", requestEmailChange);
        group.post("/email/change/confirm", confirmEmailChange);
        group.post("/email/change/resend", resendEmailChangeCode);
        group.post("/email/change/cancel", cancelEmailChange);
    });
}

async function createUser(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{
        email: string;
        password?: string;
        firstName: string;
        emailVerified?: boolean;
        signIn?: boolean;
    }>();
    const user = await Auth.createUser(
        TestUsersTable.newUser({
            email: input.email,
            firstName: input.firstName,
            ...(input.password === undefined ? {} : { password: input.password }),
        }),
        { emailVerified: input.emailVerified === true }
    );

    if (input.signIn === true)
    {
        await context.auth.establishSession(user);
    }

    return context.response.json({ id: String(TestUsersTable.rowOf(user).id) }, 201);
}

async function sendFirstPasswordLink(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ userId: string }>();
    const report = await Passwords.sendFirstPasswordLink(input.userId as AuthUserId);

    return context.response.json({ outcome: report.outcome });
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

async function sendVerificationCode(context: RouteContext): Promise<HttpResponse>
{
    const report = await EmailVerification.send(context.auth.userOrFail());

    return context.response.json({ outcome: report.outcome });
}

async function verifyEmailAddress(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ code: string }>();

    await EmailVerification.verify(context.auth.userOrFail(), input.code);

    return context.response.noContent();
}

async function showVerificationCodeStatus(context: RouteContext): Promise<HttpResponse>
{
    const status = await EmailVerification.codeStatus(context.auth.userOrFail());

    return context.response.json({
        status: status === null
            ? null
            : { codeState: status.codeState, codeExpiresAtMs: status.codeExpiresAt?.toEpochMilliseconds() ?? null },
    });
}

async function showPendingEmailChange(context: RouteContext): Promise<HttpResponse>
{
    const pending = await context.auth.pendingEmailChange();

    return context.response.json({
        pending: pending === null
            ? null
            : {
                email: pending.email,
                codeState: pending.codeState,
                codeExpiresAtMs: pending.codeExpiresAt?.toEpochMilliseconds() ?? null,
                expiresAtMs: pending.expiresAt.toEpochMilliseconds(),
            },
    });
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
    const user = TestUsersTable.rowOf(await context.auth.confirmEmailChange(input.code));

    return context.response.json({ id: String(user.id), email: user.email });
}

async function resendEmailChangeCode(context: RouteContext): Promise<HttpResponse>
{
    const report = await context.auth.resendEmailChangeCode();

    return context.response.json({ outcome: report.outcome });
}

async function cancelEmailChange(context: RouteContext): Promise<HttpResponse>
{
    await context.auth.cancelEmailChange();

    return context.response.noContent();
}
