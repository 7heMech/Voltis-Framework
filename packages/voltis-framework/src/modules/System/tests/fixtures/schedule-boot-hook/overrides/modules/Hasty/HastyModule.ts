// Composed over `app` as `modules/Hasty/HastyModule.ts`.
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import type { Schedule } from "#voltis/modules/Queue/Scheduling/Schedule";
import { Module } from "#voltis/modules/System/ModuleRegistry/Module";
import { BootTrail } from "../Zeta/Application/BootTrail";
import { SendDigestJob } from "../Zeta/Application/Jobs/SendDigestJob";

/** Declares its schedule() hook async, so the hook returns a promise. */
export class HastyModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        BootTrail.record("Hasty:register");
    }

    public override async schedule(schedule: Schedule): Promise<void>
    {
        BootTrail.record("Hasty:schedule");
        schedule.job(SendDigestJob, { audience: "hasty" }).hourly();
    }

    public override boot(_container: ServiceContainer): void
    {
        BootTrail.record("Hasty:boot");
    }
}
