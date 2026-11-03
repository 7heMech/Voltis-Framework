// Composed over `app` as `modules/Auditing/AuditingModule.ts`.
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { EventRegistrar } from "@voltis/modules/Events/EventRegistrar";
import { BootProbeEvent } from "../Zeta/Application/Events/BootProbeEvent";
import { NotifyAuditors } from "./Application/Listeners/NotifyAuditors";

/**
 * Registers a listener class whose dependency it never binds: nothing
 * else names the listener, so only its place as a root of the boot's
 * graph check can find the missing binding.
 */
export class AuditingModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // Binds nothing, the listener's dependency included.
    }

    public override events(events: EventRegistrar): void
    {
        events.listen(BootProbeEvent, NotifyAuditors);
    }
}
