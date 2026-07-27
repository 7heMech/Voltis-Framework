import type { Router } from "@voltis/modules/Http/main";
import { HoldController } from "../Controllers/HoldController";

// Routes for the drain-budget-expiry scenario.
export function registerHoldRoutes(router: Router): void
{
    // GET /health — instant buffered JSON, proving the app serves before the drain.
    router.get("/health", HoldController.health);

    // GET /hold?key=K — never finishes on its own and ignores its abort signal.
    router.get("/hold", HoldController.hold);
}
