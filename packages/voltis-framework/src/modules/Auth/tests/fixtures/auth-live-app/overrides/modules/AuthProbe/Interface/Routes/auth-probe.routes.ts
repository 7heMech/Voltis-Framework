// Composed over `queue-live-app` as `modules/AuthProbe/Interface/Routes/auth-probe.routes.ts`.
import { Auth } from "@voltis/modules/Auth/Auth";
import { EmailVerification } from "@voltis/modules/Auth/EmailVerification";
import { MagicLinks } from "@voltis/modules/Auth/MagicLinks";
import { AllowWhileImpersonatingMiddleware } from "@voltis/modules/Auth/Middleware/AllowWhileImpersonatingMiddleware";
import { RequireGuestMiddleware } from "@voltis/modules/Auth/Middleware/RequireGuestMiddleware";
import { RequireVerifiedEmailMiddleware } from "@voltis/modules/Auth/Middleware/RequireVerifiedEmailMiddleware";
import { Passwords } from "@voltis/modules/Auth/Passwords";
import type { AuthUser } from "@voltis/modules/Auth/Types/AuthUser";
import type { AuthUserId } from "@voltis/modules/Auth/Types/AuthUserId";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { HttpGroup } from "@voltis/modules/Http/Middleware/Types/MiddlewareGroupKey";
import type { Router } from "@voltis/modules/Http/Routing/Router";
import type { RouteContext } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import type { LiveAnsweredUser, LiveWhoAmI } from "@voltis/modules/Testing/Internal/Auth/SignedInLiveClient";
import { TestUsersTable } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";

/**
 * The routes every auth live case drives the fixture app through, in
 * the shape of the starter kit's own. Each makes the plain calls a
 * kit's route would make and nothing more (auth's own, the session's
 * for its CSRF token, or a read of who the request acts as), and is
 * written once here, for every case and every probe module a case adds:
 *
 * - a guest's: the CSRF token's route, sign-up, sign-in, a user made as
 *   an app's own code makes one (with or without a password, verified or
 *   not, signed in or not), a reset link asked for and used, a
 *   first-password link, a magic link asked for and used, and a page
 *   only a guest may open;
 * - who the request acts as (`/me`), for a guest too;
 * - the signed-in user's: a page that needs a signed-in user and one
 *   that needs a verified address, sign-out, a change of password, the
 *   verification code (sent, read and typed in), the change of address
 *   (asked for, read, confirmed, sent again and cancelled), signing in
 *   as another user and stopping, a delete, and two writes, one marked
 *   to run while a session acts as another user in read-only mode and
 *   one that is not.
 *
 * Every one of these pages that says who it ran as answers what `/me`
 * does (`whoAmIOf()`), and a user is answered as their id as text and
 * their address (`answeredUserOf()`). Both are exported, for a probe
 * module's own route to answer in the same shape.
 */
export function registerAuthProbeRoutes(router: Router): void
{
    router.group({ middleware: [HttpGroup.Web] }, (group) =>
    {
        group.get("/csrf-token", makeCsrfToken);
        group.post("/sign-up", signUp);
        group.post("/sign-in", signIn);
        group.post("/users", createUser);
        group.post("/password/forgot", sendResetLink);
        group.post("/password/reset", resetPassword);
        group.post("/password/first-link", sendFirstPasswordLink);
        group.post("/magic-link/send", sendMagicLink);
        group.post("/magic-link/use", signInWithMagicLink);
        group.get("/me", answerWhoAmI);
        group.get("/guest-only", answerWhoAmI).middleware(RequireGuestMiddleware);
    });

    router.group({ middleware: [HttpGroup.Web, HttpGroup.Auth] }, (group) =>
    {
        group.post("/sign-out", signOut);
        group.get("/account", answerWhoAmI);
        group.get("/verified-only", answerWhoAmI).middleware(RequireVerifiedEmailMiddleware);
        group.post("/password/change", changePassword);
        group.post("/email/verification-code", sendVerificationCode);
        group.get("/email/verification-code", showVerificationCodeStatus);
        group.post("/email/verify", verifyEmailAddress);
        group.get("/email/change", showPendingEmailChange);
        group.post("/email/change", requestEmailChange);
        group.post("/email/change/confirm", confirmEmailChange);
        group.post("/email/change/resend", resendEmailChangeCode);
        group.post("/email/change/cancel", cancelEmailChange);
        group.post("/impersonation/start", startImpersonating);
        group.post("/impersonation/stop", stopImpersonating).middleware(AllowWhileImpersonatingMiddleware);
        group.post("/users/delete", deleteUser);
        group.post("/writes/marked", answerWhoAmI).middleware(AllowWhileImpersonatingMiddleware);
        group.post("/writes/unmarked", answerWhoAmI);
    });
}

/** `user` as every route of the app answers one: their id as text and their address, or `null` for no user. */
export function answeredUserOf(user: AuthUser): LiveAnsweredUser;
export function answeredUserOf(user: AuthUser | null): LiveAnsweredUser | null;
export function answeredUserOf(user: AuthUser | null): LiveAnsweredUser | null
{
    if (user === null)
    {
        return null;
    }

    const row = TestUsersTable.rowOf(user);

    return { id: String(row.id), email: row.email };
}

/** Who the request acts as, who is signed in behind them, and what its `context.auth` reports, as `/me` answers it. */
export function whoAmIOf(context: RouteContext): LiveWhoAmI
{
    return {
        user: answeredUserOf(context.user),
        impersonator: answeredUserOf(context.auth.impersonator),
        isAuthenticated: context.auth.isAuthenticated,
        isImpersonating: context.auth.isImpersonating,
    };
}

/** Answers who the request acts as, which `/me` and every page that says who it ran as do. */
export function answerWhoAmI(context: RouteContext): HttpResponse
{
    return context.response.json(whoAmIOf(context));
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

async function resetPassword(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ token: string; password: string }>();

    await Passwords.reset({ token: input.token, password: input.password });

    return context.response.noContent();
}

async function sendFirstPasswordLink(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ userId: AuthUserId }>();
    const report = await Passwords.sendFirstPasswordLink(input.userId);

    return context.response.json({ outcome: report.outcome });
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

async function changePassword(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ currentPassword: string; password: string }>();

    await context.auth.changePassword({ currentPassword: input.currentPassword, password: input.password });

    return context.response.noContent();
}

async function sendVerificationCode(context: RouteContext): Promise<HttpResponse>
{
    const report = await EmailVerification.send(context.auth.userOrFail());

    return context.response.json({ outcome: report.outcome });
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

async function verifyEmailAddress(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ code: string }>();

    await EmailVerification.verify(context.auth.userOrFail(), input.code);

    return context.response.noContent();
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

    return context.response.json(answeredUserOf(await context.auth.confirmEmailChange(input.code)));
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

/**
 * Starts acting as the user the body names, passing on the `readOnly`
 * and `reason` it sends, when it sends them, and answers the user now
 * acted as.
 */
async function startImpersonating(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ userId: AuthUserId; readOnly?: boolean; reason?: string }>();
    const target = await Auth.findUserOrFail(input.userId);
    const actingAs = await context.auth.impersonate(target, {
        ...(input.readOnly === undefined ? {} : { readOnly: input.readOnly }),
        ...(input.reason === undefined ? {} : { reason: input.reason }),
    });

    return context.response.json(answeredUserOf(actingAs));
}

async function stopImpersonating(context: RouteContext): Promise<HttpResponse>
{
    await context.auth.stopImpersonating();

    return context.response.noContent();
}

async function deleteUser(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ userId: AuthUserId }>();

    return context.response.json({ deleted: await Auth.deleteUser(input.userId) });
}
