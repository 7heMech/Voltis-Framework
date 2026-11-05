// Composed over `minimal-app` as `modules/Signals/SignalsModule.ts`.
import { Router } from "@voltis/modules/Http/main";
import { Events } from "@voltis/modules/Events/main";
import type { EventRegistrar } from "@voltis/modules/Events/main";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { NoticeEvent } from "./Application/Events/NoticeEvent";
import { SignalEvent } from "./Application/Events/SignalEvent";
import { SignalRaisedEvent } from "./Application/Events/SignalRaisedEvent";
import { EchoSignal } from "./Application/Listeners/EchoSignal";
import { LogNotice } from "./Application/Listeners/LogNotice";
import { NoteSignal } from "./Application/Listeners/NoteSignal";
import { SignalAuditor } from "./Application/Listeners/SignalAuditor";
import { SignalTrail } from "./Application/Services/SignalTrail";
import { Trail } from "./Interface/Facades/Trail";
import { registerSignalsRoutes } from "./Interface/Routes/signals.routes";

// The module the events feature suites compose into minimal-app: every way
// a module wires a reaction, in its own events() hook. It announces its
// shutdown too, which reaches a listener while the framework's own modules
// are still open.
export class SignalsModule extends Module
{
    public register(container: ServiceContainer): void
    {
        container.requestScoped(SignalTrail, SignalTrail);
    }

    public override events(events: EventRegistrar): void
    {
        events.listen(SignalRaisedEvent, [NoteSignal, EchoSignal]);
        events.subscribe(SignalAuditor);
        events.listen(SignalEvent, async (event) =>
        {
            (await Trail.current()).add(`base: ${event.signalName}`);
        });
        events.listen(NoticeEvent, LogNotice);
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        Trail.bind(SignalTrail, container);

        const router = await container.resolve(Router);
        registerSignalsRoutes(router);
    }

    public override async shutdown(_container: ServiceContainer): Promise<void>
    {
        await Events.dispatch(new NoticeEvent("shutting down"));
    }
}
