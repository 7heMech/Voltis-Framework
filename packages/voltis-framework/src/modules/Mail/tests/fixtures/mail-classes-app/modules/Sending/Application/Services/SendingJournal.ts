/** What a fixture job or listener did with the mail it was asked to send. */
export type SendingJournalEntry = {
    /** The class that sent, such as `SendingScopedMailJob`. */
    readonly sentBy: string;

    /** The message ids of the mails it sent, in order. */
    readonly messageIds: readonly string[];
};

// Where the fixture's job and listener record what they sent, since a
// suite cannot read the return value of code the job runtime runs. A
// suite clears it before each case.
export class SendingJournal
{
    private static readonly recordedEntries: SendingJournalEntry[] = [];

    public static record(entry: SendingJournalEntry): void
    {
        SendingJournal.recordedEntries.push(entry);
    }

    public static entries(): readonly SendingJournalEntry[]
    {
        return [...SendingJournal.recordedEntries];
    }

    public static clear(): void
    {
        SendingJournal.recordedEntries.length = 0;
    }
}
