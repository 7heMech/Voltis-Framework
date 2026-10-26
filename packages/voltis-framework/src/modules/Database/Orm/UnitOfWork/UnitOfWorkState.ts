import type { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import type { ScopeOutcome } from "@voltis/modules/Container/Types/ScopeOutcome";
import { CrossRequestEntityError } from "@voltis/modules/Database/Errors/CrossRequestEntityError";
import { RequestOwnedObjectError } from "@voltis/modules/Database/Errors/RequestOwnedObjectError";
import { StagedWritesPendingError } from "@voltis/modules/Database/Errors/StagedWritesPendingError";
import { UntrackedRowError } from "@voltis/modules/Database/Errors/UntrackedRowError";
import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";
import { PartMembership } from "@voltis/modules/Database/Orm/Parts/PartMembership";
import type { PersistenceBinding } from "@voltis/modules/Database/Orm/Types/PersistenceBinding";
import type { PersistenceRecord } from "@voltis/modules/Database/Orm/Types/PersistenceRecord";
import type { RecordedKey } from "@voltis/modules/Database/Orm/Types/RecordedKey";
import type { StagingClassification } from "@voltis/modules/Database/Orm/Types/StagingClassification";
import type { TrackedObjectEntry } from "@voltis/modules/Database/Orm/Types/TrackedObjectEntry";
import { IdentityMap } from "@voltis/modules/Database/Orm/UnitOfWork/IdentityMap";
import { ManagedCellReader } from "@voltis/modules/Database/Orm/UnitOfWork/ManagedCellReader";
import type { PersistenceRegistry } from "@voltis/modules/Database/Orm/UnitOfWork/PersistenceRegistry";
import { RequestOwnedObjectMarker } from "@voltis/modules/Database/Orm/UnitOfWork/RequestOwnedObjectMarker";
import { RollbackJournal } from "@voltis/modules/Database/Orm/UnitOfWork/RollbackJournal";
import type { ScopeEndReporter } from "@voltis/modules/Database/Orm/UnitOfWork/ScopeEndReporter";
import { StagedSet } from "@voltis/modules/Database/Orm/UnitOfWork/StagedSet";
import { TrackingCapture } from "@voltis/modules/Database/Orm/UnitOfWork/TrackingCapture";
import { TransactionEndReporter } from "@voltis/modules/Database/Orm/UnitOfWork/TransactionEndReporter";
import type { UnitOfWorkSettings } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkSettings";
import { WriteShapeSnapshot } from "@voltis/modules/Database/Orm/UnitOfWork/WriteShapeSnapshot";
import { TransactionScope } from "@voltis/modules/Database/Transactions/TransactionScope";
import type { StagedEntry } from "@voltis/modules/Database/Orm/Types/StagedEntry";
import type { TransactionCommitOutcome } from "@voltis/modules/Database/Types/TransactionCommitListener";
import type { TransactionSession } from "@voltis/modules/Database/Transactions/TransactionSession";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";
import type { TransactionHook } from "@voltis/modules/Database/Types/TransactionHook";
import { log } from "@voltis/modules/Logging/Helpers/log";

/**
 * One callback queued with `afterCommit()`, as its own entry: one
 * function queued twice is two entries, and a rollback withdraws
 * exactly the entry its work queued.
 */
type QueuedAfterCommitCallback = {
    readonly callback: TransactionHook;
    readonly transactionSession: TransactionSession | null;
};

/**
 * One request scope's unit of work: the objects it tracks, its staged
 * writes and the callbacks waiting for the next commit. It lives in the
 * scope's instance store under one framework key, is created on first
 * use, and ends when the store is disposed: the request-end report runs,
 * everything it holds is dropped, and it is marked ended. Nothing
 * outside the unit of work holds a reference to it.
 *
 * Every object it hands out — a row or an entity it tracks, a row from
 * `make()`, an entity constructed in the scope — is the scope's own:
 * a proxy over the object that checks, on every read and write, that
 * the calling code runs in this scope, or in no scope at all while this
 * one lives, and refuses otherwise with `RequestOwnedObjectError`. So
 * an object one request put in a singleton or a cache yields nothing to
 * another request, and nothing once its own has ended. The request-end
 * report, which runs as the scope ends, reads its objects whatever frame
 * disposes the store, since it is synchronous and nothing else runs
 * meanwhile.
 */
export class UnitOfWorkState
{
    public static readonly displayName: string = "UnitOfWorkState";

    // Every request-owned proxy any state made, so an object already
    // owned is never wrapped twice.
    private static readonly OWNED_OBJECTS: WeakSet<object> = new WeakSet();

    /**
     * Where the state lives in the scope's instance store. The
     * `voltis.framework.` prefix cannot collide with the container's own
     * resolution keys (`modules/…#Class`, `constructor:…`, `factory:…`).
     */
    public static readonly STORE_KEY: string = "voltis.framework.UnitOfWork.state";

    public readonly identityMap: IdentityMap = new IdentityMap();
    public readonly stagedSet: StagedSet = new StagedSet();

    private readonly store: RequestScopedInstanceStore;
    private readonly registry: PersistenceRegistry;
    private readonly scopeEndReporter: ScopeEndReporter;
    private readonly settings: UnitOfWorkSettings;
    private readonly pendingAfterCommitCallbacks: QueuedAfterCommitCallback[] = [];

    // One handler for every object this scope owns; what a refusal
    // names is kept per object it wraps, and the proxy per object so a
    // refusal can find the record the registry keeps under the proxy.
    private readonly ownershipHandler: ProxyHandler<object>;
    private readonly entityNamesByOwnedObject: WeakMap<object, string | null> = new WeakMap();
    private readonly proxiesByOwnedObject: WeakMap<object, object> = new WeakMap();

    // True while the request-end report runs, which reads this scope's
    // objects from whatever frame disposed the store.
    private reporting: boolean = false;

    // The transactions this scope has staged or queued inside, each
    // given one commit listener that drops and reports what no commit
    // inside it took.
    private readonly transactionsSweptAtCommit: WeakSet<TransactionSession> = new WeakSet();

    // The objects whose rows this scope's commits deleted, until a commit
    // inserts a row for one again, so the refusals that meet one can say
    // so. Held weakly, keeping no object alive, and kept through clear(),
    // which leaves the rows deleted.
    private readonly objectsDeletedByCommit: WeakSet<object> = new WeakSet();

    private ended: boolean = false;
    private hasLoggedTrackingWarning: boolean = false;

    // The commit this scope started last, which the next one waits for;
    // `null` until the first.
    private latestCommit: Promise<void> | null = null;

    private constructor(
        store: RequestScopedInstanceStore,
        registry: PersistenceRegistry,
        scopeEndReporter: ScopeEndReporter,
        settings: UnitOfWorkSettings
    )
    {
        this.store = store;
        this.registry = registry;
        this.scopeEndReporter = scopeEndReporter;
        this.settings = settings;
        this.ownershipHandler = this.createOwnershipHandler();
    }

    /**
     * The state of a live store, created and registered on first use.
     * Synchronous from the lookup to the registration, so two first uses
     * in one request can never create two states.
     */
    public static forStore(
        store: RequestScopedInstanceStore,
        registry: PersistenceRegistry,
        scopeEndReporter: ScopeEndReporter,
        settings: UnitOfWorkSettings
    ): UnitOfWorkState
    {
        const existingState = store.get(UnitOfWorkState.STORE_KEY);

        if (existingState !== undefined)
        {
            // Only this method writes the key, so what it holds is a state.
            return existingState as UnitOfWorkState;
        }

        const state = new UnitOfWorkState(store, registry, scopeEndReporter, settings);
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
     * The object as this scope owns it: a proxy that lets a read or a
     * write through only from this scope's own frame, or from no frame
     * while the scope lives, and refuses it otherwise — so the object is
     * usable only in its own request. One already owned, by this scope
     * or another, comes back as it is. `entityName` is the class name a
     * refusal names, or `null` for a row; the table is read from the
     * record the registry holds, once the object is tracked.
     */
    public own<ObjectType extends object>(object: ObjectType, entityName: string | null): ObjectType
    {
        if (UnitOfWorkState.OWNED_OBJECTS.has(object))
        {
            return object;
        }

        const ownedObject = new Proxy(object, this.ownershipHandler);

        UnitOfWorkState.OWNED_OBJECTS.add(ownedObject);
        this.entityNamesByOwnedObject.set(object, entityName);
        this.proxiesByOwnedObject.set(object, ownedObject);

        return ownedObject as ObjectType;
    }

    /**
     * The one check every property of an owned object makes: refused
     * once this scope has ended, and from another scope's frame; let
     * through from this scope's own frame, from no frame while this
     * scope lives, and while the request-end report runs.
     */
    private requireUsableHere(ownedObject: object): void
    {
        if (this.ended)
        {
            throw this.ownershipRefusal("request-ended", ownedObject);
        }

        if (this.reporting)
        {
            return;
        }

        const currentFrame = RequestScope.currentFrame();

        if (currentFrame !== null && currentFrame.requestScopedInstanceStore !== this.store)
        {
            throw this.ownershipRefusal("other-request", ownedObject);
        }
    }

    private ownershipRefusal(reason: "other-request" | "request-ended", ownedObject: object): RequestOwnedObjectError
    {
        const proxy = this.proxiesByOwnedObject.get(ownedObject);
        const record = proxy === undefined ? null : this.registry.recordFor(proxy);

        return new RequestOwnedObjectError(
            reason,
            record === null ? null : PersistedSubject.tableNameOf(record.binding.table),
            this.entityNamesByOwnedObject.get(ownedObject) ?? null
        );
    }

    /**
     * The traps an owned object's proxy runs: each checks the calling
     * frame, then does what the object would. Two reads are answered
     * without the check, since neither carries a value of the object:
     * the marker symbol, so code that must not read the object outside
     * its request can still tell it apart from a plain value; and
     * `then`, which resolving a promise with the object reads, so a
     * promise that settles with it after its request ended settles
     * rather than rejecting with the refusal — the first read of a
     * value is still refused. The prototype is left to the default trap,
     * so `instanceof` and a class name read from the prototype work from
     * any frame.
     */
    private createOwnershipHandler(): ProxyHandler<object>
    {
        const requireUsableHere = (ownedObject: object): void => this.requireUsableHere(ownedObject);

        return {
            get: function(target, property, receiver)
            {
                if (property === RequestOwnedObjectMarker.KEY)
                {
                    return true;
                }

                if (property === "then")
                {
                    return Reflect.get(target, property, receiver);
                }

                requireUsableHere(target);

                return Reflect.get(target, property, receiver);
            },
            set: function(target, property, value, receiver)
            {
                requireUsableHere(target);

                return Reflect.set(target, property, value, receiver);
            },
            has: function(target, property)
            {
                if (property === RequestOwnedObjectMarker.KEY)
                {
                    return true;
                }

                requireUsableHere(target);

                return Reflect.has(target, property);
            },
            deleteProperty: function(target, property)
            {
                requireUsableHere(target);

                return Reflect.deleteProperty(target, property);
            },
            defineProperty: function(target, property, descriptor)
            {
                requireUsableHere(target);

                return Reflect.defineProperty(target, property, descriptor);
            },
            ownKeys: function(target)
            {
                requireUsableHere(target);

                return Reflect.ownKeys(target);
            },
            getOwnPropertyDescriptor: function(target, property)
            {
                requireUsableHere(target);

                return Reflect.getOwnPropertyDescriptor(target, property);
            },
        };
    }

    /**
     * The object this scope tracks for a loaded row: the one it already
     * holds for the row's key, so a row read twice comes back as the same
     * object with any changes made to it, or — the first time — the
     * object `materialise` builds from `storedRow`, recorded with the key
     * it was loaded under, a snapshot of its write shape (with the
     * version the row holds, on a versioned binding), the parts it owns,
     * and whether the row is retired. Synchronous from the lookup to the
     * recording, so two reads of one row resolving together still share
     * one object.
     */
    public trackLoaded(binding: PersistenceBinding, key: RecordedKey, storedRow: DatabaseRow, materialise: () => object): object
    {
        const trackedObject = this.identityMap.objectFor(binding, key.normalised, () =>
        {
            const materialisedObject = materialise();
            const loadedObject = this.own(materialisedObject, PersistedSubject.entityNameOf(materialisedObject, binding.mapping));
            const entry = {
                trackedObject: loadedObject,
                record: {
                    owner: this,
                    binding: binding,
                    key: key,
                    snapshot: WriteShapeSnapshot.capture(ManagedCellReader.snapshotShape(binding, binding.readWriteShape(loadedObject), storedRow)),
                    ownedChildren: PartMembership.childrenOf(binding, loadedObject),
                    isRetired: ManagedCellReader.isRetired(binding, storedRow),
                },
            };

            this.registry.register(entry);
            TrackingCapture.noteTracked(this.identityMap, binding, key.normalised, entry);

            return entry;
        });

        this.warnIfTrackingTooManyObjects();

        return trackedObject;
    }

    /**
     * The object this scope tracks for a row an upsert just stored: the
     * object it already holds for the row's key, brought up to date with
     * every cell of the row — the upsert's answer is what the database
     * holds now, the held object's unsaved changes included — or the row
     * itself, tracked from now on. `journal` undoes the change if a
     * rollback undoes the upsert: the held object takes its cells and its
     * record back, or the row stops being tracked. Each undo is
     * registered before its change, as the journal requires.
     */
    public trackStored(binding: PersistenceBinding, key: RecordedKey, storedRow: DatabaseRow, journal: RollbackJournal): object
    {
        const heldEntry = this.identityMap.findEntry(binding, key.normalised);

        if (heldEntry === null)
        {
            // The undo is registered before the row is tracked, as the
            // journal requires, so the entry it undoes does not exist yet:
            // tracking creates it below and fills this in. It stays null only
            // when tracking threw, and then there is nothing to undo.
            let trackedEntry: TrackedObjectEntry | null = null;

            journal.record(() =>
            {
                // Forgets this upsert's own entry and no other: an entry
                // another read tracked under the key after this one left the
                // identity map stays tracked.
                if (trackedEntry !== null)
                {
                    this.identityMap.forgetEntry(binding, key.normalised, trackedEntry);
                    this.registry.forget(trackedEntry.trackedObject);
                }
            });

            const trackedObject = this.trackLoaded(binding, key, storedRow, () => storedRow);

            trackedEntry = this.identityMap.findEntry(binding, key.normalised);

            return trackedObject;
        }

        const heldObject = heldEntry.trackedObject;
        const recordBefore = heldEntry.record;
        const previousCells = Object.keys(storedRow).map((columnPropertyName) => ({
            columnPropertyName: columnPropertyName,
            wasHeld: Object.hasOwn(heldObject, columnPropertyName),
            previousValue: Reflect.get(heldObject, columnPropertyName) as unknown,
        }));

        // Registered before the held object changes, as the journal
        // requires: the undo puts back each cell the upsert overwrote — a
        // cell the object did not hold is removed again — and the record.
        journal.record(() =>
        {
            for (const { columnPropertyName, wasHeld, previousValue } of previousCells)
            {
                if (wasHeld)
                {
                    Reflect.set(heldObject, columnPropertyName, previousValue);
                }
                else
                {
                    Reflect.deleteProperty(heldObject, columnPropertyName);
                }
            }

            heldEntry.record = recordBefore;
        });

        for (const [columnPropertyName, storedValue] of Object.entries(storedRow))
        {
            Reflect.set(heldObject, columnPropertyName, storedValue);
        }

        heldEntry.record = {
            ...recordBefore,
            snapshot: WriteShapeSnapshot.capture(ManagedCellReader.snapshotShape(binding, binding.readWriteShape(heldObject), storedRow)),
            isRetired: ManagedCellReader.isRetired(binding, storedRow),
        };

        return heldObject;
    }

    /**
     * Warns once per scope when the identity map holds more objects than
     * `database.orm.trackedObjectWarningThreshold` allows — a read that
     * loads more than a request should hold at once — pointing at the
     * ways to hold fewer. It warns in every environment, production
     * included, since a request's data is largest there; a `null`
     * threshold turns it off. Names the count, never a value.
     */
    public warnIfTrackingTooManyObjects(): void
    {
        const threshold = this.settings.trackedObjectWarningThreshold;

        if (
            this.hasLoggedTrackingWarning
            || threshold === null
            || this.identityMap.size <= threshold
        )
        {
            return;
        }

        this.hasLoggedTrackingWarning = true;

        log().channel("Database").warn(
            `The unit of work in this request scope tracks ${this.identityMap.size} objects, more than its warning ` +
            `threshold of ${threshold}, and holds every one until the scope ends. Walk a large read with chunk(), ` +
            `which releases each batch before the next, or call clear() between the batches of a loop that commits.`,
            { trackedObjectCount: this.identityMap.size, threshold: threshold }
        );
    }

    /**
     * Stages an object for the next commit: an INSERT when it is new, an
     * UPDATE when it is tracked.
     */
    public stage(stagedObject: object, binding: PersistenceBinding): void
    {
        this.classify(stagedObject, binding);
        this.stageInsideTransaction(stagedObject, (session) => this.stagedSet.stage(stagedObject, binding, session));
    }

    /**
     * Stages an object's removal — a retirement on a table with the
     * `softDeletes` option, a DELETE on any other — or drops a new
     * object's staged insert.
     */
    public remove(stagedObject: object, binding: PersistenceBinding): void
    {
        const persistence = this.classify(stagedObject, binding).persistence;

        this.stageInsideTransaction(stagedObject, (session) => this.stagedSet.remove(stagedObject, binding, persistence, session));
    }

    /** Stages an object's hard DELETE on any table, or drops a new object's staged insert. */
    public hardDelete(stagedObject: object, binding: PersistenceBinding): void
    {
        const persistence = this.classify(stagedObject, binding).persistence;

        this.stageInsideTransaction(stagedObject, (session) => this.stagedSet.hardDelete(stagedObject, binding, persistence, session));
    }

    /** Stages a tracked object's restore: a save with its retirement cleared. */
    public restore(stagedObject: object, binding: PersistenceBinding): void
    {
        const persistence = this.classify(stagedObject, binding).persistence;

        this.stageInsideTransaction(stagedObject, (session) => this.stagedSet.restore(stagedObject, binding, persistence, session));
    }

    /**
     * Runs a staging change as the transaction around it, if any, owns
     * it: the entry it leaves is tagged with the transaction, a rollback
     * of the work that staged it puts back what the object held before,
     * and the transaction's COMMIT drops and reports whatever no commit
     * inside it took. The undo is registered before the change, as the
     * journal requires, so a change from a scope that has already rolled
     * back is refused and never made. Outside any transaction the change
     * is made as it is.
     */
    private stageInsideTransaction(stagedObject: object, change: (session: TransactionSession | null) => void): void
    {
        const session = TransactionScope.innermostActiveSession();

        if (session === null)
        {
            change(null);

            return;
        }

        const entryBefore = this.stagedSet.entryFor(stagedObject);
        let entryAfter: StagedEntry | null = null;

        RollbackJournal.forTransaction(session, this).record(() =>
        {
            this.stagedSet.revertEntry(stagedObject, entryAfter, entryBefore);
        });

        this.sweepAtCommit(session);
        
        change(session);

        entryAfter = this.stagedSet.entryFor(stagedObject);
    }

    /**
     * Registers, once per transaction, the listener that runs when its
     * COMMIT is sent: what this scope staged or queued inside the
     * transaction and no commit inside it took is dropped — a later
     * commit must not write it outside the transaction it belongs to —
     * and reported. A rollback drops the listener unrun, with the work.
     */
    private sweepAtCommit(session: TransactionSession): void
    {
        if (this.transactionsSweptAtCommit.has(session))
        {
            return;
        }

        session.registerCommitListener((outcome) =>
        {
            this.abandonWorkLeftIn(session, outcome);

            return undefined;
        });
        this.transactionsSweptAtCommit.add(session);
    }

    private abandonWorkLeftIn(session: TransactionSession, outcome: TransactionCommitOutcome): void
    {
        if (this.ended)
        {
            return;
        }

        const droppedEntries = this.stagedSet.entriesStagedIn(session);

        for (const droppedEntry of droppedEntries)
        {
            this.stagedSet.unstageEntry(droppedEntry);
        }

        const callbacksKept = this.pendingAfterCommitCallbacks.filter((queuedCallback) => queuedCallback.transactionSession !== session);
        const droppedCallbackCount = this.pendingAfterCommitCallbacks.length - callbacksKept.length;

        this.pendingAfterCommitCallbacks.splice(0, this.pendingAfterCommitCallbacks.length, ...callbacksKept);
        TransactionEndReporter.report(session.connectionName, outcome, droppedEntries, droppedCallbackCount);
    }

    /**
     * Takes an object out of the next commit; it stays tracked. Refused
     * for an object another scope owns, as staging it is.
     */
    public unstage(stagedObject: object): void
    {
        const trackedEntry = this.registry.entryFor(stagedObject);

        if (trackedEntry !== null)
        {
            UnitOfWorkState.requireOwnedBy(stagedObject, trackedEntry.record, this);
        }

        this.stagedSet.unstage(stagedObject);
    }

    /**
     * Records that a commit of this scope deleted an object's row. The
     * commit's apply records it as the object stops being tracked; a
     * rollback that undoes the deletion withdraws it, and so does a later
     * commit that inserts the object's row again.
     */
    public recordDeletedByCommit(deletedObject: object): void
    {
        this.objectsDeletedByCommit.add(deletedObject);
    }

    public withdrawDeletedByCommit(persistedObject: object): void
    {
        this.objectsDeletedByCommit.delete(persistedObject);
    }

    /** Whether a commit of this scope deleted the object's row, which no commit has inserted again since. */
    public wasDeletedByCommit(persistedObject: object): boolean
    {
        return this.objectsDeletedByCommit.has(persistedObject);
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
        const queuedCallback: QueuedAfterCommitCallback = { callback: callback, transactionSession: surroundingSession };

        if (surroundingSession !== null)
        {
            // Registered before the callback is queued: a scope that has
            // already rolled back refuses the registration, and then
            // nothing is queued.
            RollbackJournal.forTransaction(surroundingSession, this).record(() =>
            {
                this.withdrawAfterCommit(queuedCallback);
            });
            this.sweepAtCommit(surroundingSession);
        }

        this.pendingAfterCommitCallbacks.push(queuedCallback);
    }

    /** How many callbacks queued with `afterCommit()` wait for the next commit. */
    public get waitingAfterCommitCallbackCount(): number
    {
        return this.pendingAfterCommitCallbacks.length;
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
     * Drops the identity map, for a long loop that loads and commits in
     * batches: the request stops holding the objects it loaded, so a row
     * read again builds a new object. An object the loop keeps keeps its
     * record, so staging it again still writes an UPDATE of its changes.
     * Refused while writes are staged: the staged set holds their objects
     * until a commit, so clearing would let none of them go. The callbacks
     * waiting for the next commit stay queued for it; `discard()` is what
     * drops them.
     */
    public clear(): void
    {
        if (this.stagedSet.size > 0)
        {
            throw new StagedWritesPendingError(this.stagedSet.size);
        }

        // TODO(VOLT-608): investigate keeping the objects clear() lets go
        // of in a weakly held index, so a row read again hands back the
        // object the app kept, and the request-end report still sees it.
        this.identityMap.clear();
    }

    /**
     * Ends the state when its scope's store is disposed: the request-end
     * report runs first, then everything the state holds is dropped
     * whatever the report did, and the state is marked ended.
     */
    public end(outcome: ScopeOutcome): void
    {
        this.reporting = true;

        try
        {
            this.scopeEndReporter.report(this, outcome);
        }
        finally
        {
            this.reporting = false;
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
     * database could have given it — as `deleted-by-commit` when a commit
     * of this scope deleted its row, since such a key cannot be inserted
     * again.
     */
    public classify(stagedObject: object, binding: PersistenceBinding): StagingClassification
    {
        const trackedEntry = this.registry.entryFor(stagedObject);

        if (trackedEntry !== null)
        {
            this.requireOwnEntry(stagedObject, trackedEntry, binding);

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
                this.wasDeletedByCommit(stagedObject) ? "deleted-by-commit" : "carries-generated-key",
                PersistedSubject.tableNameOf(binding.table),
                PersistedSubject.entityNameOf(stagedObject, binding.mapping)
            );
        }

        // TODO(VOLT-607): an object whose row a commit of this scope
        // deleted is new again here, on a table whose key the application
        // assigns, so staging it inserts its row again; decide whether to
        // keep that or refuse it as deleted-by-commit too.
        return { persistence: "new" };
    }

    /**
     * The entry this scope holds for an object, for a call that reads
     * what the unit of work recorded for it, such as its version. Refused
     * with `UntrackedRowError` for an object this request holds no record
     * of — new, before the commit that inserts it, or read outside any
     * scope (`not-tracked`), or deleted by one of its commits
     * (`deleted-by-commit`) — and, as at staging, for one another scope
     * owns or this scope holds somewhere other than the binding names.
     */
    public requireTrackedEntry(trackedObject: object, binding: PersistenceBinding): TrackedObjectEntry
    {
        const trackedEntry = this.registry.entryFor(trackedObject);

        if (trackedEntry === null)
        {
            throw new UntrackedRowError(
                this.wasDeletedByCommit(trackedObject) ? "deleted-by-commit" : "not-tracked",
                PersistedSubject.tableNameOf(binding.table),
                PersistedSubject.entityNameOf(trackedObject, binding.mapping)
            );
        }

        this.requireOwnEntry(trackedObject, trackedEntry, binding);

        return trackedEntry;
    }

    /**
     * Refuses an object another scope's unit of work owns, given the
     * record the registry holds for it: an object belongs to the scope
     * that tracked it, whether that scope is still running or has ended.
     * `askingState` is the calling code's scope, or `null` outside any,
     * where every tracked object is another scope's.
     */
    public static requireOwnedBy(persistedObject: object, record: PersistenceRecord, askingState: UnitOfWorkState | null): void
    {
        if (record.owner !== askingState)
        {
            throw new CrossRequestEntityError(
                PersistedSubject.tableNameOf(record.binding.table),
                PersistedSubject.entityNameOf(persistedObject, record.binding.mapping)
            );
        }
    }

    /**
     * Refuses an entry another scope owns, and one this scope holds under
     * another repository or table than `binding` names.
     */
    private requireOwnEntry(persistedObject: object, trackedEntry: TrackedObjectEntry, binding: PersistenceBinding): void
    {
        UnitOfWorkState.requireOwnedBy(persistedObject, trackedEntry.record, this);
        UnitOfWorkState.requireSameDestination(persistedObject, trackedEntry.record.binding, binding);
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
