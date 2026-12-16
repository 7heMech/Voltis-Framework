// Composed over `app` as `modules/Reports/ReportsModule.ts`.
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { Weekday } from "#voltis/modules/DateTime/Types/Weekday";
import type { Schedule } from "#voltis/modules/Queue/Scheduling/Schedule";
import { Module } from "#voltis/modules/System/ModuleRegistry/Module";
import { CompileReportJob } from "./Application/Jobs/CompileReportJob";

/**
 * Schedules a job whose dependency it never binds: nothing else names
 * the job, so only its place as a root of the boot's graph check can
 * find the missing binding.
 */
export class ReportsModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // Binds nothing, the job's dependency included.
    }

    public override schedule(schedule: Schedule): void
    {
        schedule.job(CompileReportJob).weeklyOn(Weekday.Monday, "06:00");
    }
}
