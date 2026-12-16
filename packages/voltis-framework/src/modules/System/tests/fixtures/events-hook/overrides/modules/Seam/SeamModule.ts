// Composed over `app` as `modules/Seam/SeamModule.ts`.
import { Module } from "#voltis/modules/System/ModuleRegistry/Module";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { EventDispatcherWiringError } from "#voltis/modules/Events/Errors/EventDispatcherWiringError";
import { Events } from "#voltis/modules/Events/Events";
import { BootTrail } from "../Zeta/Application/BootTrail";

/**
 * An application module that asks for the framework's event dispatcher in
 * its register(), as code trying to dispatch a framework event of its own
 * would, and records whether the kernel handed one out.
 */
export class SeamModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        try
        {
            Events.current().connectFrameworkEvents();
            BootTrail.record("Seam: given a framework event dispatcher");
        }
        catch (refusal)
        {
            BootTrail.record(
                refusal instanceof EventDispatcherWiringError
                    ? `Seam: refused as ${refusal.reason}`
                    : `Seam: refused with ${String(refusal)}`
            );
        }
    }
}
