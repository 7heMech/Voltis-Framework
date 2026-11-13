// Composed over `minimal-app` as `modules/Errands/Application/Services/ErrandWitness.ts`.

/** What one job, `failed()` hook or queued listener recorded when it ran. */
export type ErrandRecord = {
    readonly ranAs: "job" | "failed-hook" | "queued-listener";
    readonly key: string;
    readonly scopeId: string;
    readonly detail: Readonly<Record<string, string | number>>;
};

// A singleton, so what a job or a queued listener records in a scope of
// its own can be read back by the request that queued it, keyed by the
// errand's name.
export class ErrandWitness
{
    private readonly records: ErrandRecord[] = [];

    public record(errandRecord: ErrandRecord): void
    {
        this.records.push(errandRecord);
    }

    public recordsFor(key: string): readonly ErrandRecord[]
    {
        return this.records.filter((errandRecord) => errandRecord.key === key);
    }
}
