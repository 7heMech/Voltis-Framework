// Composed over `queue-live-app` as `modules/BundleProbe/Interface/Routes/bundle-probe.routes.ts`.
import { HttpGroup } from "@voltis/modules/Http/Middleware/Types/MiddlewareGroupKey";
import type { Router } from "@voltis/modules/Http/Routing/Router";
import { answerWhoAmI } from "../../../AuthProbe/Interface/Routes/auth-probe.routes";
import { ReadOnlyMarkLookalikeMiddleware } from "../Middleware/ReadOnlyMarkLookalikeMiddleware";

/**
 * The route the minified build's live cases drive beside `AuthProbe`'s
 * marked and unmarked writes: a write carrying a middleware of the
 * app's own that only shares the readable name of the read-only mark,
 * `AllowWhileImpersonatingMiddleware`. It answers who it ran as, as
 * AuthProbe's writes do, with AuthProbe's `answerWhoAmI()`, whose
 * folder the import names from three levels up, so it resolves both
 * where the file is kept and where it is composed.
 */
export function registerBundleProbeRoutes(router: Router): void
{
    router.group({ middleware: [HttpGroup.Web, HttpGroup.Auth] }, (group) =>
    {
        group.post("/writes/lookalike", answerWhoAmI).middleware(ReadOnlyMarkLookalikeMiddleware);
    });
}
