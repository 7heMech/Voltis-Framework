// Composed over `minimal-app` as `modules/Signals/Interface/Routes/signals.routes.ts`.
import { Events, events } from "#voltis/modules/Events/main";
import type { Router } from "#voltis/modules/Http/main";
import { SignalRaisedEvent } from "../../Application/Events/SignalRaisedEvent";
import { SignalsController } from "../Controllers/SignalsController";
import { Trail } from "../Facades/Trail";

// The routes the events feature suites drive: two controller actions, and
// two closures that reach the dispatcher as code with no base class does,
// through the facade and through the helper.
export function registerSignalsRoutes(router: Router): void
{
    router.post("/signals/raise", SignalsController.raise);
    router.post("/signals/raise-on-commit", SignalsController.raiseOnCommit);
    router.post("/signals/raise-through-facade", async (context) =>
    {
        await Events.dispatch(new SignalRaisedEvent("through the facade"));

        return context.response.json({ trail: (await Trail.current()).entries() });
    });
    router.post("/signals/raise-through-helper", async (context) =>
    {
        await events().dispatch(new SignalRaisedEvent("through the helper"));

        return context.response.json({ trail: (await Trail.current()).entries() });
    });
}
