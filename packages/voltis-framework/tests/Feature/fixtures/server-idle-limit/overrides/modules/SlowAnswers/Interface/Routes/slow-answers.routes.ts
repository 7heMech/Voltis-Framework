// Composed over `minimal-app` as `modules/SlowAnswers/Interface/Routes/slow-answers.routes.ts`.
import type { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import type { Router } from "#voltis/modules/Http/Routing/Router";
import type { RouteContext } from "#voltis/modules/Http/Routing/Types/RouteHandler";
import { SlowWork } from "../../Application/Services/SlowWork";

/** Below the server's idle limit, and above the thirty seconds a page's client waits by default. */
const ANSWERED_AFTER_MS = 31_000;

/** Above the latest moment the server's idle limit closes a quiet connection. */
const OUTLASTS_THE_LIMIT_MS = 40_000;

/**
 * Two routes whose handlers send nothing while they work: one answers
 * after 31 seconds, and one would answer after 40 seconds but stops
 * when its request ends. Each answers how its work ended.
 */
export function registerSlowAnswersRoutes(router: Router): void
{
    router.get("/slow/answer-after-31-seconds", answerAfter31Seconds);
    router.get("/slow/answer-after-40-seconds", answerAfter40Seconds);
}

async function answerAfter31Seconds(context: RouteContext): Promise<HttpResponse>
{
    return context.response.json({ work: await SlowWork.runFor(ANSWERED_AFTER_MS, context.request.signal) });
}

async function answerAfter40Seconds(context: RouteContext): Promise<HttpResponse>
{
    return context.response.json({ work: await SlowWork.runFor(OUTLASTS_THE_LIMIT_MS, context.request.signal) });
}
