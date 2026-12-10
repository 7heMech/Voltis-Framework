// Composed over `minimal-app` as `modules/CrashProbe/Interface/Routes/crash-probe.routes.ts`.
import { readFile } from "node:fs";

import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import type { Router } from "@voltis/modules/Http/main";

/** A whole number of milliseconds from the query string, or `fallbackMs` when it is absent or not one. */
function millisecondsFrom(rawValue: string | null, fallbackMs: number): number
{
    const parsed = Number(rawValue);

    return rawValue !== null && Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : fallbackMs;
}

/**
 * The routes that fail in each of the ways no kernel catches. Each answers
 * at once and fails afterwards, outside the request's awaited code, as a
 * real escaped failure does:
 *
 * - `GET /crash/timer?delayMs=<n>` — throws from a timer's callback.
 * - `GET /crash/twice?firstMs=<n>&secondMs=<n>` — throws from two timers.
 * - `GET /crash/fs` — throws from a `node:fs` callback.
 * - `GET /crash/rejection` — rejects a promise nothing awaits.
 * - `GET /crash/disposal-listener` — registers a listener that throws as
 *   the request's scope is disposed.
 * - `GET /slow?ms=<n>` — announces itself on stdout, then answers after a
 *   wait, so a test can hold a request open across a failure. The
 *   `FIXTURE_SLOW_REQUEST_ENTERED:<ms>` line tells the test the request is
 *   inside its handler.
 */
export function registerCrashProbeRoutes(router: Router): void
{
    router.get("/crash/timer", (context) =>
    {
        setTimeout(() =>
        {
            throw new Error("crash probe: thrown in a timer");
        }, millisecondsFrom(context.request.url.searchParams.get("delayMs"), 0));

        return context.response.json({ scheduled: true });
    });

    router.get("/crash/twice", (context) =>
    {
        setTimeout(() =>
        {
            throw new Error("crash probe: the first uncaught exception");
        }, millisecondsFrom(context.request.url.searchParams.get("firstMs"), 0));
        setTimeout(() =>
        {
            throw new Error("crash probe: the second uncaught exception");
        }, millisecondsFrom(context.request.url.searchParams.get("secondMs"), 300));

        return context.response.json({ scheduled: true });
    });

    router.get("/crash/fs", (context) =>
    {
        readFile("/a/path/the/crash/probe/never/creates", () =>
        {
            throw new Error("crash probe: thrown in a node:fs callback");
        });

        return context.response.json({ scheduled: true });
    });

    router.get("/crash/rejection", (context) =>
    {
        void Promise.reject(new Error("crash probe: a rejection nothing awaits"));

        return context.response.json({ scheduled: true });
    });

    router.get("/crash/disposal-listener", (context) =>
    {
        RequestScope.requireFrame().requestScopedInstanceStore.onDispose(() =>
        {
            throw new Error("crash probe: a disposal listener threw");
        });

        return context.response.json({ registered: true });
    });

    router.get("/slow", async (context) =>
    {
        const delayMs = millisecondsFrom(context.request.url.searchParams.get("ms"), 400);

        console.log(`FIXTURE_SLOW_REQUEST_ENTERED:${delayMs}`);
        await Bun.sleep(delayMs);

        return context.response.json({ completed: true, sleptForMs: delayMs });
    });
}
