// Composed over `minimal-app` as `modules/Audit/AuditModule.ts`.
import type { EventRegistrar } from "@voltis/modules/Events/main";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { SignalRaisedEvent } from "../Signals/Application/Events/SignalRaisedEvent";
import { HearSignal } from "./Application/Listeners/HearSignal";

// A second module that listens to the Signals module's application event,
// wiring the reaction in its own events() hook.
export class AuditModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // Nothing to bind: the listener is a concrete class the container
        // builds from its constructor.
    }

    public override events(events: EventRegistrar): void
    {
        events.listen(SignalRaisedEvent, HearSignal);
    }
}
