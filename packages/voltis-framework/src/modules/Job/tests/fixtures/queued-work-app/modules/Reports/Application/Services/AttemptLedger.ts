// A service the fixture's jobs and listener depend on, through their
// constructors and their handle() methods. A suite that binds it
// request-scoped gets one instance per attempt, shared by both. It counts
// the instances made of it, so a suite can see whether a job was built at
// all: building one builds a ledger.
export class AttemptLedger
{
    public static instancesMade: number = 0;

    public readonly notes: string[] = [];

    public constructor()
    {
        AttemptLedger.instancesMade += 1;
    }
}
