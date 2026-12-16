// Composed over `queue-live-app` as `modules/Hist/HistModule.ts`.
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import type { Schedule } from "#voltis/modules/Queue/Scheduling/Schedule";
import { Module } from "#voltis/modules/System/ModuleRegistry/Module";
import { HistDigestJob } from "./Application/Jobs/HistDigestJob";

/**
 * Schedules `HistDigestJob` twice: daily at 06:00 in London on the
 * `database` connection, beside the framework's prune entry there, and
 * every hour on the `sync` connection, which no worker can serve, so
 * `queue:stats` has an entry that never runs to warn of.
 */
export class HistModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // Nothing to bind: the job resolves from the dependency map.
    }

    public override schedule(schedule: Schedule): void
    {
        schedule.job(HistDigestJob, { audience: "operations" }, { connection: "database" })
            .dailyAt("06:00")
            .timezone("Europe/London");
        schedule.job(HistDigestJob, { audience: "nobody" }, { connection: "sync" }).hourly();
    }
}
