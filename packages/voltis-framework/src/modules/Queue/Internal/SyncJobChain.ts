import { AsyncLocalStorage } from "node:async_hooks";

import type { SyncJobChainLink } from "#voltis/modules/Queue/Types/SyncJobChainLink";

/**
 * The storage box lives on `globalThis` so every bundle copy shares ONE
 * `AsyncLocalStorage` instance — a chain entered through one copy must be
 * seen by a push made through another. The full cross-bundle rationale is
 * documented once, on `GlobalServiceSlot`.
 */
const SYNC_JOB_CHAIN_STORAGE_KEY = Symbol.for("voltis.framework.SyncJobChain.storage");

type SyncJobChainStorageBox = {
    readonly storage: AsyncLocalStorage<SyncJobChainLink>;
};

/**
 * The chain of sync jobs the calling code runs inside, oldest first, by name:
 * a sync job that queues a sync job, which queues another, builds a chain
 * three long. It lets the runner refuse a chain past
 * `MAXIMUM_SYNC_JOB_DEPTH`, almost always a cycle, which every `await` hides
 * from the call stack.
 *
 * It also carries what the innermost job has heard reported. A sync job's
 * failure reaches the job that queued it as the error its code threw, so
 * that job usually fails on the same error, and its own exception chain
 * would report it again: a refused cycle would write one entry per job in
 * it. Each job therefore has its own record of the failures the jobs it
 * queued reported, and its chain does not report one of them again.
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

    /** Where the calling code runs: an empty chain outside any sync job. */
    private static readonly OUTSIDE_ANY_SYNC_JOB: SyncJobChainLink = {
        jobNames: [],
        failuresReportedToInnermostJob: null,
    };

    /** Where the calling code runs in a chain of sync jobs. */
    public static current(): SyncJobChainLink
    {
        return SyncJobChain.readStorage().getStore() ?? SyncJobChain.OUTSIDE_ANY_SYNC_JOB;
    }

    /** Runs `work` at `link`. */
    public static async run<ResultType>(link: SyncJobChainLink, work: () => Promise<ResultType>): Promise<ResultType>
    {
        return await SyncJobChain.readStorage().run(link, work);
    }

    private static readStorage(): AsyncLocalStorage<SyncJobChainLink>
    {
        const globalRecord = globalThis as Record<PropertyKey, unknown>;
        const existingBox = globalRecord[SYNC_JOB_CHAIN_STORAGE_KEY] as SyncJobChainStorageBox | undefined;

        if (existingBox !== undefined)
        {
            return existingBox.storage;
        }

        const freshBox: SyncJobChainStorageBox = { storage: new AsyncLocalStorage<SyncJobChainLink>() };

        globalRecord[SYNC_JOB_CHAIN_STORAGE_KEY] = freshBox;

        return freshBox.storage;
    }
}
