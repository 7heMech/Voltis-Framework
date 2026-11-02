/** How a savepoint scope stands: open, or how it ended. */
export type SavepointScopeFrameState = "open" | "released" | "rolled back" | "abandoned";

/**
 * One savepoint scope as the async code running in it sees it: its
 * savepoint, and the scope it was opened in (`null` when it was opened
 * at the transaction's top level). A frame outlives its scope — work
 * the scope started and did not await still carries it — so it keeps
 * how the scope ended: released into its parent, rolled back, or
 * abandoned, when the scope around it ended first and rolled it back
 * with it.
 *
 * A scope that queues outside work — the unit of work's flush — makes
 * work from outside it wait until it ends (`waitUntilEnded()`) instead
 * of refusing it.
 */
export class SavepointScopeFrame
{
    private currentState: SavepointScopeFrameState = "open";
    private readonly endedSignal: PromiseWithResolvers<void> = Promise.withResolvers<void>();

    public constructor(
        public readonly savepointName: string,
        public readonly parent: SavepointScopeFrame | null,
        public readonly queuesOutsideWork: boolean = false
    )
    {
    }

    public get state(): SavepointScopeFrameState
    {
        return this.currentState;
    }

    /**
     * Returns a promise that settles once the scope has ended, however
     * it ended. It never rejects, so work waiting on it re-enters the
     * session and meets the rules as they then stand.
     */
    public waitUntilEnded(): Promise<void>
    {
        return this.endedSignal.promise;
    }

    /** True when this scope is `scope`, or was opened inside it at any depth. */
    public isWithin(scope: SavepointScopeFrame): boolean
    {
        for (let frame: SavepointScopeFrame | null = this; frame !== null; frame = frame.parent)
        {
            if (frame === scope)
            {
                return true;
            }
        }

        return false;
    }

    /**
     * Record how the scope ended. The first ending stands: a scope
     * abandoned by the scope around it stays abandoned when its own
     * exit later reports a rollback.
     */
    public end(ending: Exclude<SavepointScopeFrameState, "open">): void
    {
        if (this.currentState === "open")
        {
            this.currentState = ending;
            this.endedSignal.resolve();
        }
    }
}
