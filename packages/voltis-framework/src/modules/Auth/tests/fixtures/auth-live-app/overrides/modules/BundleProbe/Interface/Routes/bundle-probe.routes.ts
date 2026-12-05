// Composed over `queue-live-app` as `modules/BundleProbe/Interface/Routes/bundle-probe.routes.ts`.
import { Auth } from "@voltis/modules/Auth/Auth";
import { AllowWhileImpersonatingMiddleware } from "@voltis/modules/Auth/Middleware/AllowWhileImpersonatingMiddleware";
import { Passwords } from "@voltis/modules/Auth/Passwords";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { HttpGroup } from "@voltis/modules/Http/Middleware/Types/MiddlewareGroupKey";
import type { Router } from "@voltis/modules/Http/Routing/Router";
import type { RouteContext } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import { TestUsersTable } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";
import { ReadOnlyMarkLookalikeMiddleware } from "../Middleware/ReadOnlyMarkLookalikeMiddleware";

/**
 * The routes the minified build's live cases drive beside `AuthProbe`'s,
 * each in the shape of the starter kit's own: a reset with the token a
 * reset link carried, a change of address and its confirmation, starting
 * to sign in as another user in read-only mode, and three writes that
 * answer who they ran as: one with no mark, one marked to run in
 * read-only mode with `AllowWhileImpersonatingMiddleware`, and one with
 * a middleware of the app's own that only shares the mark's readable
 * name.
 */
export function registerBundleProbeRoutes(router: Router): void
{
    router.group({ middleware: [HttpGroup.Web] }, (group) =>
    {
        group.post("/password/reset", resetPassword);
    });

    router.group({ middleware: [HttpGroup.Web, HttpGroup.Auth] }, (group) =>
    {
        group.post("/email/change", requestEmailChange);
        group.post("/email/change/confirm", confirmEmailChange);
        group.post("/impersonation/start", startImpersonatingReadOnly);
        group.post("/impersonation/unmarked", answerWhoTheWriteRanAs);
        group.post("/impersonation/marked", answerWhoTheWriteRanAs).middleware(AllowWhileImpersonatingMiddleware);
        group.post("/impersonation/lookalike", answerWhoTheWriteRanAs).middleware(ReadOnlyMarkLookalikeMiddleware);
    });
}

async function resetPassword(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ token: string; password: string }>();

    await Passwords.reset({ token: input.token, password: input.password });

    return context.response.noContent();
}

async function requestEmailChange(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ email: string; currentPassword: string }>();
    const requested = await context.auth.requestEmailChange({ email: input.email, currentPassword: input.currentPassword });

    return context.response.json({ outcome: requested.outcome });
}

async function confirmEmailChange(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ code: string }>();
    const user = TestUsersTable.rowOf(await context.auth.confirmEmailChange(input.code));

    return context.response.json({ email: user.email });
}

async function startImpersonatingReadOnly(context: RouteContext): Promise<HttpResponse>
{
    const input = await context.request.json<{ userId: string }>();
    const target = await Auth.findUserOrFail(Number(input.userId));
    const actingAs = TestUsersTable.rowOf(await context.auth.impersonate(target, { readOnly: true }));

    return context.response.json({ actingAs: actingAs.email });
}

function answerWhoTheWriteRanAs(context: RouteContext): HttpResponse
{
    const impersonator = context.auth.impersonator;

    return context.response.json({
        ranAs: TestUsersTable.rowOf(context.user).email,
        impersonator: impersonator === null ? null : TestUsersTable.rowOf(impersonator).email,
    });
}
