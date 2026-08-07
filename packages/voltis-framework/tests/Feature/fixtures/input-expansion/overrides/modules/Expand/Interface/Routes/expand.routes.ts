// Composed over `minimal-app` as `modules/Expand/Interface/Routes/expand.routes.ts`.
import type { Router } from "@voltis/modules/Http/main";
import { ExpandController } from "../Controllers/ExpandController";

// Routes exercised by the bracket-key input-expansion feature suite. Each maps
// to an ExpandController action so the request flows through the real
// controller-resolution path and the assembled bracket-expansion engine rather
// than a plain closure.
export function registerExpandRoutes(router: Router): void
{
    // POST /expand — echoes the bracket-expanded FORM body.
    router.post("/expand", ExpandController.echoBody);

    // GET /expand — echoes the bracket-expanded QUERY string.
    router.get("/expand", ExpandController.echoQuery);
}
