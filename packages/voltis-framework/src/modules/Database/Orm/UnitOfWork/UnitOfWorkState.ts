import type { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import type { ScopeOutcome } from "@voltis/modules/Container/Types/ScopeOutcome";
import { CrossRequestEntityError } from "@voltis/modules/Database/Errors/CrossRequestEntityError";
import { StagedWritesPendingError } from "@voltis/modules/Database/Errors/StagedWritesPendingError";
import { UntrackedRowError } from "@voltis/modules/Database/Errors/UntrackedRowError";
import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";
import { PartMembership } from "@voltis/modules/Database/Orm/Parts/PartMembership";
import type { PersistenceBinding } from "@voltis/modules/Database/Orm/Types/PersistenceBinding";
import type { RecordedKey } from "@voltis/modules/Database/Orm/Types/RecordedKey";
import type { StagingClassification } from "@voltis/modules/Database/Orm/Types/StagingClassification";
import { IdentityMap } from "@voltis/modules/Database/Orm/UnitOfWork/IdentityMap";
import type { PersistenceRegistry } from "@voltis/modules/Database/Orm/UnitOfWork/PersistenceRegistry";
import { RollbackJournal } from "@voltis/modules/Database/Orm/UnitOfWork/RollbackJournal";
import type { ScopeEndReporter } from "@voltis/modules/Database/Orm/UnitOfWork/ScopeEndReporter";
import { StagedSet } from "@voltis/modules/Database/Orm/UnitOfWork/StagedSet";
import { WriteShapeSnapshot } from "@voltis/modules/Database/Orm/UnitOfWork/WriteShapeSnapshot";
import type { TransactionSession } from "@voltis/modules/Database/Transactions/TransactionSession";
import type { TransactionHook } from "@voltis/modules/Database/Types/TransactionHook";

/**
 * One callback queued with `afterCommit()`, as its own entry: one
 * function queued twice is two entries, and a rollback withdraws
 * exactly the entry its work queued.
 */
type QueuedAfterCommitCallback = {
    readonly callback: TransactionHook;
};

/**
 * One request scope's unit of work: the objects it tracks, its staged
 * writes and the callbacks waiting for the next commit. It lives in the
 * scope's instance store under one framework key, is created on first
 * use, and ends when the store is disposed: the request-end report runs,
 * everything it holds is dropped, and it is marked ended. Nothing
 * outside the unit of work holds a reference to it.
 */
export class UnitOfWorkState
{
    public static readonly displayName: string = "UnitOfWorkState";

    /**
     * Where the state lives in the scope's instance store. The
     * `voltis.framework.` prefix cannot collide with the container's own
     * resolution keys (`modules/…#Class`, `constructor:…`, `factory:…`).
     */
    public static readonly STORE_KEY: string = "voltis.framework.UnitOfWork.state";

    public readonly identityMap: IdentityMap = new IdentityMap();
    public readonly stagedSet: StagedSet = new StagedSet();

    private readonly registry: PersistenceRegistry;
    private readonly scopeEndReporter: ScopeEndReporter;
    private readonly pendingAfterCommitCallbacks: QueuedAfterCommitCallback[] = [];
    private ended: boolean = false;

    // The commit this scope started last, which the next one waits for;
    // `null` until the first.
    private latestCommit: Promise<void> | null = null;

    private constructor(registry: PersistenceRegistry, scopeEndReporter: ScopeEndReporter)
    {
        this.registry = registry;
        this.scopeEndReporter = scopeEndReporter;
    }

    /**
     * The state of a live store, created and registered on first use.
     * Synchronous from the lookup to the registration, so two first uses
     * in one request can never create two states.
     */
    public static forStore(
        store: RequestScopedInstanceStore,
        registry: PersistenceRegistry,
        scopeEndReporter: ScopeEndReporter
    ): UnitOfWorkState
    {
        const existingState = store.get(UnitOfWorkState.STORE_KEY);

        if (existingState !== undefined)
        {
            // Only this method writes the key, so what it holds is a state.
            return existingState as UnitOfWorkState;
        }

        const state = new UnitOfWorkState(registry, scopeEndReporter);
        store.set(UnitOfWorkState.STORE_KEY, state);

        // Closes over the state rather than reading it back: the store
        // clears its instances before its disposal listeners run.
        store.onDispose((outcome) =>
        {
            state.end(outcome);
        });

        return state;
    }

    public get isEnded(): boolean
    {
        return this.ended;
    }

    /**
     * The object this scope tracks for a loaded row: the one it already
     * holds for the row's key, so a row read twice comes back as the same
     * object with any changes made to it, or — the first time — the
     * object `materialise` builds, recorded with the key it was loaded
     * under, a snapshot of its write shape and the parts it owns.
     * Synchronous from the lookup to the recording, so two reads of one
     * row resolving together still share one object.
     */
    public trackLoaded(binding: PersistenceBinding, key: RecordedKey, materialise: () => object): object
    {
        return this.identityMap.objectFor(binding, key.normalised, () =>
        {
            const loadedObject = materialise();
            const entry = {
                trackedObject: loadedObject,
                record: {
                    owner: this,
                    binding: binding,
                    key: key,
                    snapshot: WriteShapeSnapshot.capture(binding.readWriteShape(loadedObject)),
                    ownedChildren: PartMembership.childrenOf(binding, loadedObject),
                },
            };

            this.registry.register(entry);

            return entry;
        });
    }

    /**
     * Stages an object for the next commit: an INSERT when it is new, an
     * UPDATE when it is tracked.
     */
    public stage(stagedObject: object, binding: PersistenceBinding): void
    {
        this.classify(stagedObject, binding);
        this.stagedSet.stage(stagedObject, binding);
    }

    /** Stages an object's removal, or drops a new object's staged insert. */
    public remove(stagedObject: object, binding: PersistenceBinding): void
    {
        this.stagedSet.remove(stagedObject, binding, this.classify(stagedObject, binding).persistence);
    }

    /** Takes an object out of the next commit; it stays tracked. */
    public unstage(stagedObject: object): void
    {
        this.stagedSet.unstage(stagedObject);
    }

    /**
     * Runs a commit once every commit this scope started before it has
     * settled, however each ended, so a request's commits run one at a
     * time, in the order they were called.
     */
    public async commitInTurn(commitWork: () => Promise<void>): Promise<void>
    {
        const previousCommit = this.latestCommit;
        const thisCommit = (async (): Promise<void> =>
        {
            if (previousCommit !== null)
            {
                // Its outcome is its own caller's to handle; this commit
                // only waits for it to finish.
                await Promise.allSettled([previousCommit]);
            }

            await commitWork();
        })();

        this.latestCommit = thisCommit;
        await thisCommit;
    }

    /**
     * Queues a callback for the next successful commit. Queued inside a
     * transaction (`surroundingSession`), it belongs to the work that
     * queued it: if a rollback undoes that work before a commit takes
     * the callback, the callback is withdrawn, so a retried attempt that
     * queues it again runs it once.
     */
    public queueAfterCommit(callback: TransactionHook, surroundingSession: TransactionSession | null): void
    {
        const queuedCallback: QueuedAfterCommitCallback = { callback: callback };

        if (surroundingSession !== null)
        {
            // Registered before the callback is queued: a scope that has
            // already rolled back refuses the registration, and then
            // nothing is queued.
            RollbackJournal.forTransaction(surroundingSession, this).record(() =>
            {
                this.withdrawAfterCommit(queuedCallback);
            });
        }

        this.pendingAfterCommitCallbacks.push(queuedCallback);
    }

    /**
     * Hands over the callbacks waiting for the next commit, in the order
     * they were queued, and stops holding them: a commit that stands
     * runs them, or queues them on the transaction around it.
     */
    public takeAfterCommitCallbacks(): readonly TransactionHook[]
    {
        return this.pendingAfterCommitCallbacks.splice(0).map((queuedCallback) => queuedCallback.callback);
    }

    /**
     * A callback a commit has already taken has left the queue, and the
     * hook that commit queued for it follows the commit's own scope, so
     * withdrawing it leaves nothing to do.
     */
    private withdrawAfterCommit(queuedCallback: QueuedAfterCommitCallback): void
    {
        const queuePosition = this.pendingAfterCommitCallbacks.indexOf(queuedCallback);

        // `indexOf()` gives -1 when the callback is no longer queued: a
        // commit already took it, or `discard()` dropped it, so there is
        // nothing to withdraw.
        if (queuePosition !== -1)
        {
            this.pendingAfterCommitCallbacks.splice(queuePosition, 1);
        }
    }

    /**
     * Drops the staged writes and the waiting callbacks. Tracked objects
     * stay tracked, with any changes made to them in memory, so staging
     * one again writes it.
     */
    public discard(): void
    {
        this.stagedSet.clear();
        this.pendingAfterCommitCallbacks.length = 0;
    }

    /**
     * Stops tracking every object, for a long loop that loads and commits
     * in batches. Refused while writes are staged: they belong to the
     * objects being dropped.
     */
    public clear(): void
    {
        if (this.stagedSet.size > 0)
        {
            throw new StagedWritesPendingError(this.stagedSet.size);
        }

        this.identityMap.clear();
    }

    /**
     * Ends the state when its scope's store is disposed: the request-end
     * report runs first, then everything the state holds is dropped
     * whatever the report did, and the state is marked ended.
     */
    public end(outcome: ScopeOutcome): void
    {
        try
        {
            this.scopeEndReporter.report(this, outcome);
        }
        finally
        {
            this.identityMap.clear();
            this.stagedSet.clear();
            this.pendingAfterCommitCallbacks.length = 0;
            this.ended = true;
        }
    }

    /**
     * Whether an object being staged, removed or committed is new to the
     * unit of work or tracked by this scope, with the entry this scope
     * holds for a tracked one. Refuses an object another scope owns, one
     * this scope tracks or has staged somewhere other than the binding
     * names, and an untracked object that already holds a key only the
     * database could have given it.
     */
    public classify(stagedObject: object, binding: PersistenceBinding): StagingClassification
    {
        const trackedEntry = this.registry.entryFor(stagedObject);

        if (trackedEntry !== null)
        {
            const record = trackedEntry.record;

            if (record.owner !== this)
            {
                throw new CrossRequestEntityError(
                    PersistedSubject.tableNameOf(record.binding.table),
                    PersistedSubject.entityNameOf(stagedObject, record.binding.mapping)
                );
            }

            UnitOfWorkState.requireSameDestination(stagedObject, record.binding, binding);

            return { persistence: "tracked", entry: trackedEntry };
        }

        const stagedBinding = this.stagedSet.bindingFor(stagedObject);

        if (stagedBinding !== null)
        {
            UnitOfWorkState.requireSameDestination(stagedObject, stagedBinding, binding);
        }

        if (binding.keyIsDatabaseGenerated && binding.readKey(stagedObject) !== null)
        {
            throw new UntrackedRowError(
                "carries-generated-key",
                PersistedSubject.tableNameOf(binding.table),
                PersistedSubject.entityNameOf(stagedObject, binding.mapping)
            );
        }

        return { persistence: "new" };
    }

    private static requireSameDestination(
        stagedObject: object,
        knownBinding: PersistenceBinding,
        requestedBinding: PersistenceBinding
    ): void
    {
        if (knownBinding.mapping === requestedBinding.mapping && knownBinding.table === requestedBinding.table)
        {
            return;
        }

        throw new UntrackedRowError(
            "tracked-elsewhere",
            PersistedSubject.tableNameOf(requestedBinding.table),
            PersistedSubject.entityNameOf(stagedObject, requestedBinding.mapping)
        );
    }
}
