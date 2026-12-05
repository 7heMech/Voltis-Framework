// Composed over `queue-live-app` as `modules/MailProbe/Interface/Routes/mail-probe.routes.ts`.
import { EmailVerification } from "@voltis/modules/Auth/EmailVerification";
import { MagicLinks } from "@voltis/modules/Auth/MagicLinks";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { HttpGroup } from "@voltis/modules/Http/Middleware/Types/MiddlewareGroupKey";
import type { Router } from "@voltis/modules/Http/Routing/Router";
import type { RouteContext } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import { TestUsersTable } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";

/**
 * The routes the auth mail live cases drive the fixture app through,
 * each in the shape of the starter kit's own: a guest's request for a
 * magic link, and, for a signed-in user, a verification code and a
 * change of email address, each with the read the kit's page makes of
 * how its code stands. Every answer is JSON a case compares as it is,
 * with each time written as milliseconds since the epoch.
 */
export function registerMailProbeRoutes(router: Router): void
{
    router.group({ middleware: [HttpGroup.Web] }, (group) =>
    {
        group.post("/mail-probe/magic-link", sendMagicLink);
    });

    router.group({ middleware: [HttpGroup.Web, HttpGroup.Auth] }, (group) =>
    {
        group.post("/mail-probe/verification", sendVerificationCode);
        group.get("/mail-probe/verification", showVerificationCodeStatus);
        group.post("/mail-probe/email-change", requestEmailChange);
        group.get("/mail-probe/email-change", showPendingEmailChange);
        group.post("/mail-probe/email-change/resend", resendEmailChangeCode);
        group.post("/mail-probe/email-change/cancel", cancelEmailChange);
        group.post("/mail-probe/email-change/confirm", confirmEmailChange);
    });
}

async function sendMagicLink(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ email: string }>();

    await MagicLinks.send(input.email);

    return context.response.noContent();
}

async function sendVerificationCode(context: RouteContext): Promise<HttpResponse>
{
    const sent = await EmailVerification.send(context.auth.userOrFail());

    return context.response.json({ outcome: sent.outcome });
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

async function requestEmailChange(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ email: string; currentPassword: string }>();
    const requested = await context.auth.requestEmailChange({ email: input.email, currentPassword: input.currentPassword });

    return context.response.json({ outcome: requested.outcome });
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
            },
    });
}

async function resendEmailChangeCode(context: RouteContext): Promise<HttpResponse>
{
    const resent = await context.auth.resendEmailChangeCode();

    return context.response.json({ outcome: resent.outcome });
}

async function cancelEmailChange(context: RouteContext): Promise<HttpResponse>
{
    await context.auth.cancelEmailChange();

    return context.response.noContent();
}

async function confirmEmailChange(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ code: string }>();
    const user = TestUsersTable.rowOf(await context.auth.confirmEmailChange(input.code));

    return context.response.json({ user: { id: String(user.id), email: user.email } });
}
