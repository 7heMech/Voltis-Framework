import type { Router } from "@voltis/modules/Http/main";
import { DrainController } from "../Controllers/DrainController";

// Routes exercised by the graceful-drain feature suite. Each maps to a
// DrainController action so requests flow through the real controller
// resolution path and the assembled HTTP surface.
export function registerDrainRoutes(router: Router): void
{
    // GET /health — instant buffered JSON, the liveness probe either side of a drain.
    router.get("/health", DrainController.health);

    // GET /slow?key=K&ms=N — slow but finite, must complete across a shutdown.
    router.get("/slow", DrainController.slow);

    // GET /sse/live?key=K — an open event stream the drain has to end proactively.
    router.get("/sse/live", DrainController.liveEvents);
}
