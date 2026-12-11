// Composed over `app` as `modules/alpha/alphaModule.ts`.
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import type { EventRegistrar } from "#voltis/modules/Events/EventRegistrar";
import type { Schedule } from "#voltis/modules/Queue/Scheduling/Schedule";
import { Module } from "#voltis/modules/System/ModuleRegistry/Module";
import { BootTrail } from "../Zeta/Application/BootTrail";
import { SendDigestJob } from "../Zeta/Application/Jobs/SendDigestJob";

/**
 * Records each hook it runs, and schedules the digest on the `reports`
 * connection; `Zeta` sorts before it by code unit, so it runs second.
 */
export class alphaModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        BootTrail.record("alpha:register");
    }

    public override events(_events: EventRegistrar): void
    {
        BootTrail.record("alpha:events");
    }

    public override schedule(schedule: Schedule): void
    {
        BootTrail.record("alpha:schedule");
        schedule.job(SendDigestJob, { audience: "alpha" }, { connection: "reports" }).hourly();
    }

    public override boot(_container: ServiceContainer): void
    {
        BootTrail.record("alpha:boot");
    }
}
