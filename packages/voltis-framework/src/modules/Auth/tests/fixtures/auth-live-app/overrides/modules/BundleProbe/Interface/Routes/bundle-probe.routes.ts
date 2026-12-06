// Composed over `queue-live-app` as `modules/BundleProbe/Interface/Routes/bundle-probe.routes.ts`.
import { HttpGroup } from "@voltis/modules/Http/Middleware/Types/MiddlewareGroupKey";
import type { Router } from "@voltis/modules/Http/Routing/Router";
import { answerWhoAmI } from "../../../AuthProbe/Interface/Routes/auth-probe.routes";
import { AuthServicesController } from "../Controllers/AuthServicesController";
import { ReadOnlyMarkLookalikeMiddleware } from "../Middleware/ReadOnlyMarkLookalikeMiddleware";

/**
 * The routes the minified build's live cases drive beside `AuthProbe`'s:
 *
 * - a write carrying a middleware of the app's own that only shares the
 *   readable name of the read-only mark,
 *   `AllowWhileImpersonatingMiddleware`, beside AuthProbe's marked and
 *   unmarked writes. It answers who it ran as, as AuthProbe's writes
 *   do, with AuthProbe's `answerWhoAmI()`, whose folder the import names
 *   from three levels up, so it resolves both where the file is kept
 *   and where it is composed;
 * - a page whose controller takes auth's four services through its
 *   constructor, `AuthServicesController`, which reads nothing of the
 *   request and so needs no middleware group.
 */
export function registerBundleProbeRoutes(router: Router): void
{
    router.group({ middleware: [HttpGroup.Web, HttpGroup.Auth] }, (group) =>
    {
        group.post("/writes/lookalike", answerWhoAmI).middleware(ReadOnlyMarkLookalikeMiddleware);
    });

    router.get("/auth-services", AuthServicesController.show);
}
