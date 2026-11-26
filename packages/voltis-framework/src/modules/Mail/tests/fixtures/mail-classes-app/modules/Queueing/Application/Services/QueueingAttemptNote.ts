/**
 * A dependency a queued mail class takes, which a case binds as
 * request-scoped: one instance for each scope a mail is built in. Each
 * instance takes the next number, so two builds that were given the same
 * instance, or different ones, can be told apart.
 */
export class QueueingAttemptNote
{
    private static instancesMade: number = 0;

    public readonly number: number;

    public constructor()
    {
        QueueingAttemptNote.instancesMade += 1;
        this.number = QueueingAttemptNote.instancesMade;
    }

    public static resetNumbering(): void
    {
        QueueingAttemptNote.instancesMade = 0;
    }
}
