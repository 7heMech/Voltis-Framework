// Composed over `app` as `modules/alpha/alphaModule.ts`.
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { EventRegistrar } from "@voltis/modules/Events/EventRegistrar";
import { Events } from "@voltis/modules/Events/Events";
import { BootTrail } from "../Zeta/Application/BootTrail";
import { BootProbeEvent } from "../Zeta/Application/Events/BootProbeEvent";

export class alphaModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        BootTrail.record("alpha:register");
    }

    public override events(events: EventRegistrar): void
    {
        BootTrail.record("alpha:events");
        events.listen(BootProbeEvent, (event) => BootTrail.record(`alpha heard ${event.dispatchedBy}`));
    }

    public override async boot(_container: ServiceContainer): Promise<void>
    {
        BootTrail.record("alpha:boot");

        // Registration closed before any module booted, so a dispatch
        // here reaches every module's listeners, Zeta's included.
        await Events.dispatch(new BootProbeEvent("alpha's boot"));
    }
}
