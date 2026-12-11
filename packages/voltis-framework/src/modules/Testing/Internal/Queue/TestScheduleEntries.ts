import { LeaseLost } from "#voltis/modules/Job/Enums/LeaseLost";
import { ScheduleTaskKey } from "#voltis/modules/Queue/Scheduling/Internal/ScheduleTaskKey";
import { ScheduleOccurrences } from "#voltis/modules/Queue/Scheduling/ScheduleOccurrences";
import type { ScheduleEntry } from "#voltis/modules/Queue/Scheduling/Types/ScheduleEntry";
import type { QueueableWork } from "#voltis/modules/Queue/Types/QueueableWork";

/**
 * Schedule entries for suites that hand a `ScheduleRunner` its entries
 * directly, with no module's `schedule()` hook to declare them. Each
 * queues a report job of a class key no app has, carrying `{ label }`,
 * on the `database` connection's `default` queue, with three attempts, a
 * fixed one-second backoff and no timeout, declared by
 * {@link DECLARED_BY}. The label makes each entry's task key its own.
 */
export class TestScheduleEntries
{
    public static readonly displayName: string = "TestScheduleEntries";

    public static readonly JOB_KEY: string = "modules/Reports/Application/Jobs/CompileReportJob.ts#CompileReportJob";

    public static readonly DECLARED_BY: string = "modules/Reports/ReportsModule.ts";

    /** An entry queueing the report job with `{ label }`, on `expression` read in `timeZone`, each run delayed by `delayMs`. */
    public static reportEntry(label: string, expression: string, timeZone: string = "UTC", delayMs: number = 0): ScheduleEntry
    {
        const work: QueueableWork = {
            kind: "job",
            classKey: TestScheduleEntries.JOB_KEY,
            className: "CompileReportJob",
            encodedPayload: { label: label },
            options: {
                connection: "database",
                queue: "default",
                delayMs: delayMs,
                maxAttempts: 3,
                timeoutMs: null,
                backoff: { kind: "fixed", everyMs: 1_000 },
                onLeaseLost: LeaseLost.Retry,
                runOnce: false,
            },
        };
        const occurrences = new ScheduleOccurrences(expression, timeZone);

        return {
            taskKey: ScheduleTaskKey.of(work, occurrences),
            work: work,
            occurrences: occurrences,
            declaredBy: TestScheduleEntries.DECLARED_BY,
        };
    }
}
