// Composed over `app` as `modules/Keeper/KeeperModule.ts`.
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import type { Schedule } from "#voltis/modules/Queue/Scheduling/Schedule";
import { Module } from "#voltis/modules/System/ModuleRegistry/Module";
import { BootTrail } from "../Zeta/Application/BootTrail";
import { SendDigestJob } from "../Zeta/Application/Jobs/SendDigestJob";

/**
 * Keeps the schedule its hook was given, and declares an entry on it
 * from boot(), after registration has closed: the mistake the kernel's
 * step must refuse rather than let change a fixed schedule.
 */
export class KeeperModule extends Module
{
    private keptSchedule: Schedule | null = null;

    public register(_container: ServiceContainer): void
    {
        BootTrail.record("Keeper:register");
    }

    public override schedule(schedule: Schedule): void
    {
        BootTrail.record("Keeper:schedule");
        this.keptSchedule = schedule;
    }

    public override boot(_container: ServiceContainer): void
    {
        BootTrail.record("Keeper:boot");
        this.keptSchedule?.job(SendDigestJob, { audience: "keeper" }).hourly();
    }
}
