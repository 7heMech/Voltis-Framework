import { AsyncLocalStorage } from "node:async_hooks";

import type { SavepointScopeFrame } from "#voltis/modules/Database/Transactions/SavepointScopeFrame";
import type { TransactionSession } from "#voltis/modules/Database/Transactions/TransactionSession";

/**
 * The storage box lives on `globalThis` so every bundle copy shares ONE
 * `AsyncLocalStorage` instance — a scope entered through one copy must
 * be observed by a statement issued through another. The full
 * cross-bundle rationale is documented once, on `GlobalServiceSlot`.
 */
const SAVEPOINT_SCOPE_STORAGE_KEY = Symbol.for("voltis.framework.SavepointScopeContext.storage");

type SavepointScopeStorageBox = {
    readonly storage: AsyncLocalStorage<ReadonlyMap<TransactionSession, SavepointScopeFrame>>;
};

/**
 * Which savepoint scope async code runs in, per transaction session —
 * the `TransactionScope` shape one level down. The runner runs a
 * scope's work under a map extended with that scope's frame, so
 * everything the work issues, however deep its async graph, can be
 * told apart from a sibling's under `Promise.all`; the session reads
 * the frame to refuse work from outside the open scope and to tag the
 * hooks and rollback listeners a scope registers. Keyed by session
 * rather than connection name: a manual transaction is never ambient,
 * and its scopes need the same answer.
 *
 * Deliberately absent from `FrameworkGlobalsReset`, for the reason
 * `TransactionScope` is: the box holds only the ALS instance, outside
 * a run it reads empty, and frames die with the async graphs that
 * created them.
 */
export abstract class SavepointScopeContext
{
    public static readonly displayName: string = "SavepointScopeContext";

    private static readonly EMPTY_MAP: ReadonlyMap<TransactionSession, SavepointScopeFrame> = new Map();

    /**
     * Run `work` inside `frame` for `session`. The work's return value
     * (promise included) passes through unchanged, and thrown errors
     * propagate unaltered.
     */
    public static run<ReturnType>(
        session: TransactionSession,
        frame: SavepointScopeFrame,
        work: () => ReturnType
    ): ReturnType
    {
        const extendedMap = new Map(SavepointScopeContext.currentMap());

        extendedMap.set(session, frame);

        return SavepointScopeContext.readStorage().run(extendedMap, work);
    }

    /**
     * The scope `session`'s work runs in at this point of the async
     * graph — `null` at the transaction's top level, outside every
     * savepoint scope.
     */
    public static frameFor(session: TransactionSession): SavepointScopeFrame | null
    {
        return SavepointScopeContext.currentMap().get(session) ?? null;
    }

    private static currentMap(): ReadonlyMap<TransactionSession, SavepointScopeFrame>
    {
        return SavepointScopeContext.readStorage().getStore() ?? SavepointScopeContext.EMPTY_MAP;
    }

    private static readStorage(): AsyncLocalStorage<ReadonlyMap<TransactionSession, SavepointScopeFrame>>
    {
        const globalRecord = globalThis as Record<PropertyKey, unknown>;
        const existingBox = globalRecord[SAVEPOINT_SCOPE_STORAGE_KEY] as SavepointScopeStorageBox | undefined;

        if (existingBox !== undefined)
        {
            return existingBox.storage;
        }

        const freshBox: SavepointScopeStorageBox = {
            storage: new AsyncLocalStorage<ReadonlyMap<TransactionSession, SavepointScopeFrame>>(),
        };

        globalRecord[SAVEPOINT_SCOPE_STORAGE_KEY] = freshBox;

        return freshBox.storage;
    }
}
