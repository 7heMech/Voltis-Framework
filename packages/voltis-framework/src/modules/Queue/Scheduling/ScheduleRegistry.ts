import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import type { Instant } from "@voltis/modules/DateTime/Instant";
import { ScheduleDefinitionError } from "@voltis/modules/Queue/Errors/ScheduleDefinitionError";
import { ScheduleDraft } from "@voltis/modules/Queue/Scheduling/Internal/ScheduleDraft";
import type { ScheduleEntry } from "@voltis/modules/Queue/Scheduling/Types/ScheduleEntry";
import type { QueueableWork } from "@voltis/modules/Queue/Types/QueueableWork";

/**
 * Every schedule entry the application declared, the framework's own
 * included. Entries are declared while the registry is open, during the
 * boot, and fixed when it closes: closing completes each one, which is
 * where an entry given no frequency, or declared twice, fails the boot.
 * One registry serves a boot.
 */
export class ScheduleRegistry
{
    public static readonly displayName: string = "ScheduleRegistry";

    private readonly drafts: ScheduleDraft[] = [];

    /** The completed entries, or `null` while entries can still be declared. */
    private closedEntries: readonly ScheduleEntry[] | null = null;

    /** `defaultTimeZone` is the application's `app.timezone`, or `null` when it declares none. */
    public constructor(private readonly defaultTimeZone: string | null) {}

    /** Whether entries can still be declared. */
    public get isOpen(): boolean
    {
        return this.closedEntries === null;
    }

    /**
     * Begins an entry for `work`, which the queue has checked.
     * `validatedJobClass` is the job's class when boot-time graph
     * validation should walk it.
     */
    public addDraft(work: QueueableWork, validatedJobClass: ServiceConstructor | null, declaredBy: string): ScheduleDraft
    {
        const draft = new ScheduleDraft(work, validatedJobClass, declaredBy, () => this.isOpen);

        if (this.isOpen === false)
        {
            throw draft.refusal(
                "registration-closed",
                "it was declared after schedule registration closed. Schedules are declared only inside a module's " +
                "schedule() hook, which runs once while the application boots."
            );
        }

        this.drafts.push(draft);

        return draft;
    }

    /**
     * Completes every entry and stops accepting more. `now` is where each
     * entry's check that it ever comes due starts from.
     */
    public close(now: Instant): void
    {
        if (this.closedEntries !== null)
        {
            return;
        }

        const entries: ScheduleEntry[] = [];
        const declaredByTaskKey = new Map<string, string>();

        for (const draft of this.drafts)
        {
            const entry = draft.toEntry(this.defaultTimeZone, now);
            const firstDeclaredBy = declaredByTaskKey.get(entry.taskKey);

            if (firstDeclaredBy !== undefined)
            {
                throw new ScheduleDefinitionError(
                    "duplicate-entry",
                    entry.declaredBy,
                    `the entry of ${entry.work.className} with the frequency '${entry.occurrences.expression}' in ` +
                    `${entry.occurrences.timeZone} is declared twice on the connection '${entry.work.options.connection}' ` +
                    `with the same payload, the first time by ${firstDeclaredBy}. Each run would be queued once, so declare it once.`
                );
            }

            declaredByTaskKey.set(entry.taskKey, entry.declaredBy);
            entries.push(entry);
        }

        this.closedEntries = entries;
    }

    /**
     * The entries, once registration has closed. `null` before then: what
     * runs is not known until every module has declared its own.
     */
    public entries(): readonly ScheduleEntry[] | null
    {
        return this.closedEntries;
    }

    /**
     * The job classes the application's entries name, once each: the roots
     * boot-time graph validation walks, so a missing binding below a
     * scheduled job fails the boot. One of the framework's own jobs is
     * built by its factory, so it is not among them.
     */
    public validatedJobClasses(): readonly ServiceConstructor[]
    {
        const jobClasses = new Set<ServiceConstructor>();

        for (const draft of this.drafts)
        {
            if (draft.validatedJobClass !== null)
            {
                jobClasses.add(draft.validatedJobClass);
            }
        }

        return [...jobClasses];
    }
}
