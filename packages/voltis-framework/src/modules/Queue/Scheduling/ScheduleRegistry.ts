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
        const firstEntryByTaskKey = new Map<string, ScheduleEntry>();

        for (const draft of this.drafts)
        {
            const entry = draft.toEntry(this.defaultTimeZone, now);
            const firstEntry = firstEntryByTaskKey.get(entry.taskKey);

            if (firstEntry !== undefined)
            {
                throw ScheduleRegistry.duplicateEntryRefusal(entry, firstEntry);
            }

            firstEntryByTaskKey.set(entry.taskKey, entry);
            entries.push(entry);
        }

        this.closedEntries = entries;
    }

    /**
     * The refusal of an entry that is `firstEntry` again: the same job,
     * payload, connection and zone, coming due at the same times, whether
     * its expression is written as the first one's is or otherwise.
     */
    private static duplicateEntryRefusal(entry: ScheduleEntry, firstEntry: ScheduleEntry): ScheduleDefinitionError
    {
        const connection = entry.work.options.connection;
        const zone = entry.occurrences.timeZone;
        const detail = entry.occurrences.expression === firstEntry.occurrences.expression
            ? `the entry of ${entry.work.className} with the frequency '${entry.occurrences.expression}' in ${zone} is ` +
                `declared twice on the connection '${connection}' with the same payload, the first time by ` +
                `${firstEntry.declaredBy}. Each run would be queued once, so declare it once.`
            : `the entry of ${entry.work.className} with the frequency '${entry.occurrences.expression}' in ${zone} ` +
                `comes due at the same times as its entry with the frequency '${firstEntry.occurrences.expression}', ` +
                `declared by ${firstEntry.declaredBy} on the connection '${connection}' with the same payload. The two ` +
                "are one entry written two ways, so declare it once.";

        return new ScheduleDefinitionError("duplicate-entry", entry.declaredBy, detail);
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
