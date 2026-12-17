// Composed over `detached-server-app` as `modules/DevProbe/Interface/Routes/dev-probe.routes.ts`.
import { config } from "#voltis/modules/Config/Helpers/config";
import type { Router } from "#voltis/modules/Http/main";

/**
 * `GET /slow?ms=<n>` writes a marker line, then sleeps before it
 * answers, so a test can hold a request in flight across a restart and
 * check it is answered in full. The `DEV_PROBE_SLOW_REQUEST_ENTERED`
 * line is the handshake: the server writes to the terminal `dev` runs
 * in, so the line reaches the test through `dev`'s own output, and the
 * test changes a file only once it has.
 *
 * `GET /env-markers` answers with the two markers the server read from
 * its environment, one a case sets in `.env` and one it sets in the
 * shell, so a case can see which values a restarted server holds.
 */
export function registerDevProbeRoutes(router: Router): void
{
    router.get("/slow", async (context) => {
        const delayMs = Number(context.request.url.searchParams.get("ms") ?? "1000");

        console.log(`DEV_PROBE_SLOW_REQUEST_ENTERED:${delayMs}`);
        await Bun.sleep(delayMs);

        return context.response.json({ completed: true, sleptForMs: delayMs });
    });

    router.get("/env-markers", (context) => {
        return context.response.json({
            fileMarker: config.getOrFail<string>("env.DEV_PROBE_FILE_MARKER"),
            shellMarker: config.getOrFail<string>("env.DEV_PROBE_SHELL_MARKER"),
        });
    });
}
