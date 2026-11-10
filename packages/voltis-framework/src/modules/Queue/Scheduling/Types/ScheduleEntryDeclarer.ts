import type { ScheduleDraft } from "@voltis/modules/Queue/Scheduling/Internal/ScheduleDraft";
import type { QueueOptions } from "@voltis/modules/Queue/Types/QueueOptions";

/**
 * Declares one entry for the registry: it checks the job, its payload and
 * its options with the queue, and refuses what the queue would. Given to
 * each `Schedule` by what builds it.
 */
export type ScheduleEntryDeclarer = (job: unknown, payload: unknown, options: QueueOptions | undefined) => ScheduleDraft;
