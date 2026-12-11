// Composed over `minimal-app` as `modules/ShutdownProbe/Interface/Routes/shutdown-probe.routes.ts`.
import type { Router } from "#voltis/modules/Http/main";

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
 * The route the signal-shutdown feature tests hold open across a signal:
 *
 * - `GET /slow?ms=<n>` — announces itself on stdout, then sleeps before
 *   responding, so a test can hold a request in flight across a real
 *   SIGTERM/SIGINT and check the client still receives the complete body.
 *   The `FIXTURE_SLOW_REQUEST_ENTERED:<ms>` line is the dispatch handshake:
 *   the spawning test waits for it before delivering a signal, so the
 *   signal is guaranteed to land while the request is genuinely in flight.
 *
 * The instant is-it-serving probe (`GET /hello`) comes from the composition
 * base's own Hello module, so it is not repeated here.
 */
export function registerShutdownProbeRoutes(router: Router): void
{
    router.get("/slow", async (context) => {
        const delayMs = resolveRequestedDelayMs(context.request.url.searchParams.get("ms"));

        // The handshake line — by the time this reaches the parent's
        // captured stdout, the request is tracked and inside its handler.
        console.log(`FIXTURE_SLOW_REQUEST_ENTERED:${delayMs}`);

        await Bun.sleep(delayMs);

        return context.response.json({ completed: true, sleptForMs: delayMs });
    });
}
