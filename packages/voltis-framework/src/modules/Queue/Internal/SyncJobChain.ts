import { AsyncLocalStorage } from "node:async_hooks";

/**
 * The storage box lives on `globalThis` so every bundle copy shares ONE
 * `AsyncLocalStorage` instance — a chain entered through one copy must be
 * seen by a push made through another. The full cross-bundle rationale is
 * documented once, on `GlobalServiceSlot`.
 */
const SYNC_JOB_CHAIN_STORAGE_KEY = Symbol.for("voltis.framework.SyncJobChain.storage");

type SyncJobChainStorageBox = {
    readonly storage: AsyncLocalStorage<readonly string[]>;
};

/**
 * The chain of sync jobs the calling code runs inside, oldest first, by name:
 * a sync job that queues a sync job, which queues another, builds a chain
 * three long. It lets the runner refuse a chain past
 * `MAXIMUM_SYNC_JOB_DEPTH`, almost always a cycle, which every `await` hides
 * from the call stack.
 *
 * Each sync job runs in a clean async context, which clears every store, this
 * one and the event dispatcher's chain included. So the runner reads the chain
 * before entering that context and sets it again inside.
 *
 * Not in `FrameworkGlobalsReset`, like `DispatchChain`: its `globalThis` box
 * holds only the `AsyncLocalStorage`, which holds nothing outside a run.
 */
export class SyncJobChain
{
    public static readonly displayName: string = "SyncJobChain";

    /**
     * The most jobs a chain may hold. Generous enough for any real cascade,
     * and reached within milliseconds by a cycle. Not a setting: a chain
     * deeper than this is a design to change, not a limit to raise.
     */
    public static readonly MAXIMUM_SYNC_JOB_DEPTH: number = 100;

    /** The chain the calling code runs inside: empty outside any sync job. */
    public static current(): readonly string[]
    {
        return SyncJobChain.readStorage().getStore() ?? [];
    }

    /** Runs `work` inside `chain`. */
    public static async run<ResultType>(chain: readonly string[], work: () => Promise<ResultType>): Promise<ResultType>
    {
        return await SyncJobChain.readStorage().run(chain, work);
    }

    private static readStorage(): AsyncLocalStorage<readonly string[]>
    {
        const globalRecord = globalThis as Record<PropertyKey, unknown>;
        const existingBox = globalRecord[SYNC_JOB_CHAIN_STORAGE_KEY] as SyncJobChainStorageBox | undefined;

        if (existingBox !== undefined)
        {
            return existingBox.storage;
        }

        const freshBox: SyncJobChainStorageBox = { storage: new AsyncLocalStorage<readonly string[]>() };

        globalRecord[SYNC_JOB_CHAIN_STORAGE_KEY] = freshBox;

        return freshBox.storage;
    }
}
