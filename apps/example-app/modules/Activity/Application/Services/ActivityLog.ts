import { Service } from '@shared/Application/Services/Service';
import type { ActivityEntryDTO } from '@modules/Activity/Application/DTOs/ActivityEntryDTO';

// The activity the module's listeners record, kept in memory for the life
// of the process. ActivityModule registers it as a singleton, so every
// listener, the controller and the Activity facade share one log. It holds
// plain values only — never an object a request owns — and keeps the newest
// entries alone, since nothing persists it.
export class ActivityLog extends Service
{
    public static readonly displayName: string = 'ActivityLog';

    private static readonly MAXIMUM_ENTRIES: number = 100;

    private readonly recordedEntries: ActivityEntryDTO[] = [];

    public record(entry: ActivityEntryDTO): void
    {
        this.recordedEntries.unshift(entry);
        this.recordedEntries.splice(ActivityLog.MAXIMUM_ENTRIES);
    }

    /** Every entry, newest first. */
    public entries(): readonly ActivityEntryDTO[]
    {
        return [...this.recordedEntries];
    }

    /** The entries about `subject`, in the order they were recorded. */
    public entriesAbout(subject: string): readonly ActivityEntryDTO[]
    {
        return this.recordedEntries.filter((entry) => entry.subject === subject).toReversed();
    }
}
