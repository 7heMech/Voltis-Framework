// Composed over `live-app` as `modules/Wiki/Interface/Routes/wiki.routes.ts`.
import type { Router } from "#voltis/modules/Http/main";
import { WikiController } from "../Controllers/WikiController";

// The routes the ORM's assembled cases drive, each to a WikiController
// action, so every request runs through controller resolution and the
// handlers the container builds for it.
export function registerWikiRoutes(router: Router): void
{
    router.post("/wiki/pages", WikiController.write);
    router.get("/wiki/pages/:id", WikiController.show);
    router.put("/wiki/pages/:id", WikiController.rewrite);
    router.post("/wiki/recent/rewrite", WikiController.rewriteRecent);
    router.post("/wiki/revisions", WikiController.writeRevision);
    router.post("/wiki/imports", WikiController.importPage);
    router.post("/wiki/imports/after-revision", WikiController.importPageAfterRevision);
    router.post("/wiki/imports/in-transaction", WikiController.importPageInsideTransaction);
    router.post("/wiki/imports/unscoped", WikiController.importPageUnscoped);
}
