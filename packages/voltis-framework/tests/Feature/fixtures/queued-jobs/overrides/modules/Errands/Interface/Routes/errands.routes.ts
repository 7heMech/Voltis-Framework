// Composed over `minimal-app` as `modules/Errands/Interface/Routes/errands.routes.ts`.
import type { Router } from "#voltis/modules/Http/main";
import { Queue, queue } from "#voltis/modules/Queue/main";
import { RunErrandJob } from "../../Application/Jobs/RunErrandJob";
import { ErrandsController } from "../Controllers/ErrandsController";

// The routes the queued-jobs feature suite drives: controller actions,
// and two closures that queue as code with no base class does, through
// the facade and through the helper.
export function registerErrandsRoutes(router: Router): void
{
    router.post("/errands/run", ErrandsController.run);
    router.post("/errands/refuse", ErrandsController.refuse);
    router.post("/errands/file", ErrandsController.file);
    router.get("/errands/:key", ErrandsController.show);
    router.post("/errands/run-through-facade", async (context) =>
    {
        await Queue.push(RunErrandJob, { key: "through the facade" });

        return context.response.json({ queued: true });
    });
    router.post("/errands/run-through-helper", async (context) =>
    {
        await queue().push(RunErrandJob, { key: "through the helper" });

        return context.response.json({ queued: true });
    });
}
