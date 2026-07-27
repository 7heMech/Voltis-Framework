import type { Router } from "@voltis/modules/Http/main";

const DEFAULT_SLOW_ROUTE_DELAY_MS: number = 400;

function resolveRequestedDelayMs(rawDelay: string | null): number
{
    if (rawDelay === null)
    {
        return DEFAULT_SLOW_ROUTE_DELAY_MS;
    }

    const parsedDelay = Number(rawDelay);

    if (Number.isSafeInteger(parsedDelay) === false || parsedDelay < 0)
    {
        return DEFAULT_SLOW_ROUTE_DELAY_MS;
    }

    return parsedDelay;
}

/**
 * Routes the signal-shutdown feature tests drive:
 *
 * - `GET /hello` — an instant response, used only to prove the server is
 *   genuinely serving before a signal is sent.
 * - `GET /slow?ms=<n>` — sleeps before responding, so a test can hold a
 *   request in flight across a real SIGTERM/SIGINT and check the client
 *   still receives the complete body.
 */
export function registerShutdownProbeRoutes(router: Router): void
{
    router.get("/hello", (context) => {
        return context.response.json({ message: "hello" });
    });

    router.get("/slow", async (context) => {
        const delayMs = resolveRequestedDelayMs(context.request.url.searchParams.get("ms"));

        await Bun.sleep(delayMs);

        return context.response.json({ completed: true, sleptForMs: delayMs });
    });
}
