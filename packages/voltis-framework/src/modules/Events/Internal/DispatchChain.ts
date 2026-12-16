import { AsyncLocalStorage } from "node:async_hooks";

import type { EventConstructor } from "#voltis/modules/Events/Types/EventConstructor";

/**
 * The storage box lives on `globalThis` so every bundle copy shares ONE
 * `AsyncLocalStorage` instance — a chain entered through one copy must
 * be seen by a dispatch made through another. The full cross-bundle
 * rationale is documented once, on `GlobalServiceSlot`.
 */
const DISPATCH_CHAIN_STORAGE_KEY = Symbol.for("voltis.framework.DispatchChain.storage");

type DispatchChainStorageBox = {
    readonly storage: AsyncLocalStorage<readonly EventConstructor[]>;
};

/**
 * The chain of event deliveries the calling code runs inside, oldest
 * first: a listener that dispatches an event, whose listener dispatches
 * another, builds a chain three long. Each delivery that reaches a
 * listener runs inside a chain one longer than its caller's, so the
 * dispatcher can refuse one that passes `MAXIMUM_DISPATCH_DEPTH` —
 * almost always a cycle, which every `await` hides from the call stack.
 *
 * A chain follows its async work: separate requests, and sibling
 * dispatches made one after another, never add to each other's depth.
 * Only a dispatch made inside another's delivery nests.
 *
 * Not in `FrameworkGlobalsReset`, like `TrackingCapture`: its
 * `globalThis` box holds only the `AsyncLocalStorage`, which holds
 * nothing outside a run.
 */
export class DispatchChain
{
    public static readonly displayName: string = "DispatchChain";

    /**
     * The most deliveries a chain may hold. Generous enough for any
     * real cascade of events, and reached within milliseconds by a
     * cycle. Not a setting: a chain deeper than this is a design to
     * change, not a limit to raise.
     */
    public static readonly MAXIMUM_DISPATCH_DEPTH: number = 100;

    /** The chain the calling code runs inside: empty outside any delivery. */
    public static current(): readonly EventConstructor[]
    {
        return DispatchChain.readStorage().getStore() ?? [];
    }

    /** Runs `work` inside `chain`. */
    public static async run<ResultType>(chain: readonly EventConstructor[], work: () => Promise<ResultType>): Promise<ResultType>
    {
        return await DispatchChain.readStorage().run(chain, work);
    }

    private static readStorage(): AsyncLocalStorage<readonly EventConstructor[]>
    {
        const globalRecord = globalThis as Record<PropertyKey, unknown>;
        const existingBox = globalRecord[DISPATCH_CHAIN_STORAGE_KEY] as DispatchChainStorageBox | undefined;

        if (existingBox !== undefined)
        {
            return existingBox.storage;
        }

        const freshBox: DispatchChainStorageBox = { storage: new AsyncLocalStorage<readonly EventConstructor[]>() };

        globalRecord[DISPATCH_CHAIN_STORAGE_KEY] = freshBox;

        return freshBox.storage;
    }
}
