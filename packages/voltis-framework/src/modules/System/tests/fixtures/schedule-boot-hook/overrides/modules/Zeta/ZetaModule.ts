// Composed over `app` as `modules/Zeta/ZetaModule.ts`.
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { EventRegistrar } from "@voltis/modules/Events/EventRegistrar";
import type { Schedule } from "@voltis/modules/Queue/Scheduling/Schedule";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";
import { BootTrail } from "./Application/BootTrail";
import { SendDigestJob } from "./Application/Jobs/SendDigestJob";

/** Records each hook it runs, and schedules a digest on the default connection. */
export class ZetaModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        BootTrail.record("Zeta:register");
    }

    public override events(_events: EventRegistrar): void
    {
        BootTrail.record("Zeta:events");
    }

    public override schedule(schedule: Schedule): void
    {
        BootTrail.record("Zeta:schedule");
        schedule.job(SendDigestJob, { audience: "zeta" }).dailyAt("09:00");
    }

    public override boot(_container: ServiceContainer): void
    {
        BootTrail.record("Zeta:boot");
    }
}
