import type { ScheduleOccurrences } from "@voltis/modules/Queue/Scheduling/ScheduleOccurrences";
import type { QueueableWork } from "@voltis/modules/Queue/Types/QueueableWork";

/**
 * One declared schedule, fixed once the application has booted: the work
 * it queues, checked then, and when it comes due.
 */
export type ScheduleEntry = {
    /**
     * The stable key its record is kept under. It changes when the job,
     * its payload, its connection, its expression or its time zone does,
     * so a changed entry is a new one.
     */
    readonly taskKey: string;

    readonly work: QueueableWork;
    readonly occurrences: ScheduleOccurrences;

    /** What declared it: a module's file, or the framework. */
    readonly declaredBy: string;
};
