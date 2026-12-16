// Composed over `app` as `modules/Zeta/ZetaModule.ts`.
import { Module } from "#voltis/modules/System/ModuleRegistry/Module";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import type { EventRegistrar } from "#voltis/modules/Events/EventRegistrar";
import { BootTrail } from "./Application/BootTrail";
import { BootProbeEvent } from "./Application/Events/BootProbeEvent";

export class ZetaModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        BootTrail.record("Zeta:register");
    }

    public override events(events: EventRegistrar): void
    {
        BootTrail.record("Zeta:events");
        events.listen(BootProbeEvent, (event) => BootTrail.record(`Zeta heard ${event.dispatchedBy}`));
    }

    public override boot(_container: ServiceContainer): void
    {
        BootTrail.record("Zeta:boot");
    }
}
