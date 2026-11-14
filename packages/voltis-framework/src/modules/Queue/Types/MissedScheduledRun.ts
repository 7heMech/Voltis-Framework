import type { Instant } from "@voltis/modules/DateTime/Instant";
import type { ScheduleEntry } from "@voltis/modules/Queue/Scheduling/Types/ScheduleEntry";

/**
 * A schedule entry whose most recent run came due and was not queued:
 *
 * - `never-recorded`: no worker has recorded the entry, so no worker running
 *   this version of the application has started for its connection.
 * - `behind`: a worker once queued its runs, and none has been queued since
 *   the run due at `firstMissedRunDueAt`.
 */
export type MissedScheduledRun =
    | { readonly state: "never-recorded"; readonly entry: ScheduleEntry }
    | { readonly state: "behind"; readonly entry: ScheduleEntry; readonly firstMissedRunDueAt: Instant };
