import type { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import type { RequestScopeFrame } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import type { ScopeOutcome } from "@voltis/modules/Container/Types/ScopeOutcome";
import { CrossRequestEntityError } from "@voltis/modules/Database/Errors/CrossRequestEntityError";
import { RequestOwnedObjectError } from "@voltis/modules/Database/Errors/RequestOwnedObjectError";
import { StagedWritesPendingError } from "@voltis/modules/Database/Errors/StagedWritesPendingError";
import { TransactionSettledError } from "@voltis/modules/Database/Errors/TransactionSettledError";
import { UntrackedRowError } from "@voltis/modules/Database/Errors/UntrackedRowError";
import { DecodedServerText } from "@voltis/modules/Database/Drivers/DecodedServerText";
import { DomainBridge } from "@voltis/modules/Database/Orm/Internal/DomainBridge";
import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";
import { TableConnection } from "@voltis/modules/Database/Orm/Internal/TableConnection";
import { PartMembership } from "@voltis/modules/Database/Orm/Parts/PartMembership";
import type { CommitPlan } from "@voltis/modules/Database/Orm/Types/CommitPlan";
import type { OwnedObjectLookup } from "@voltis/modules/Database/Orm/Types/OwnedObjectLookup";
import type { PersistenceBinding } from "@voltis/modules/Database/Orm/Types/PersistenceBinding";
import type { PersistencePlace } from "@voltis/modules/Database/Orm/Types/PersistencePlace";
import type { PersistenceRecord } from "@voltis/modules/Database/Orm/Types/PersistenceRecord";
import type { QueuedAfterCommitCallback } from "@voltis/modules/Database/Orm/Types/QueuedAfterCommitCallback";
import type { RecordedKey } from "@voltis/modules/Database/Orm/Types/RecordedKey";
import type { RequestOwnership } from "@voltis/modules/Database/Orm/Types/RequestOwnership";
import type { StagingClassification } from "@voltis/modules/Database/Orm/Types/StagingClassification";
import type { TrackedObjectEntry } from "@voltis/modules/Database/Orm/Types/TrackedObjectEntry";
import { HandedOutDate } from "@voltis/modules/Database/Orm/UnitOfWork/HandedOutDate";
import { IdentityMap } from "@voltis/modules/Database/Orm/UnitOfWork/IdentityMap";
import { ManagedCellReader } from "@voltis/modules/Database/Orm/UnitOfWork/ManagedCellReader";
import { OwnedCollectionAccess } from "@voltis/modules/Database/Orm/UnitOfWork/OwnedCollectionAccess";
import { OwnedValueCopier } from "@voltis/modules/Database/Orm/UnitOfWork/OwnedValueCopier";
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
import type { TableDefinition } from "@voltis/modules/Database/Schema/TableDefinition";
import type { TransactionCommitOutcome } from "@voltis/modules/Database/Types/TransactionCommitListener";
import type { TransactionSession } from "@voltis/modules/Database/Transactions/TransactionSession";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
import type { RequestOwnedObjectReason } from "@voltis/modules/Database/Types/RequestOwnedObjectReason";
import type { TransactionHook } from "@voltis/modules/Database/Types/TransactionHook";
import { log } from "@voltis/modules/Logging/Helpers/log";

/**
 * One object a scope owns: the object itself, which holds its values,
 * the proxy the scope hands out for it, the class name a refusal names,
 * or `null` for a row, whether it is held as an object the ORM hands
 * out as itself or as a value read off one, and, for a row `make()`
 * made, the table it was made for, which is the one place it may be
 * staged; `null` for any other object.
 */
type OwnedObjectRecord = {
    readonly ownedObject: object;
    readonly proxy: object;
    readonly entityName: string | null;
    readonly heldAs: Exclude<RequestOwnership, "none">;
    readonly newRowTable: TableDefinition | null;
};

/** The hook `console.log`, `Bun.inspect` and `util.inspect` call to render an object. */
type InspectionHook = (depth: number, options: object, inspect: (value: unknown, options: object) => string) => string;

/**
 * One request scope's unit of work: the objects it tracks, its staged
 * writes and the callbacks waiting for the next commit. It lives in the
 * scope's instance store under one framework key, is created on first
 * use, and ends when the store is disposed: the request-end report runs,
 * everything it holds is dropped, and it is marked ended. Nothing
 * outside the unit of work holds a reference to it.
 *
 * Every object it hands out — a row or an entity it tracks, a row from
 * `make()`, an entity constructed in the scope — is its request's own:
 * a proxy over the object that checks, on every read and write, that
 * the calling code runs in the same request, or is work that request
 * runs outside its frame through `runOutside()`, and refuses otherwise
 * with `RequestOwnedObjectError`. So an object one request put in a
 * singleton or a cache yields nothing to another request, and nothing
 * once its own request has ended. What is read off such an object is
 * owned the same way, or copied — a date as a copy whose setters write
 * through to the object's own — and a value stored on it is copied in,
 * a row or an entity aside, which keeps its identity. So the object
 * shares no plain object, array, `Map`, `Set`, bytes or date with code
 * another request can reach, with these exceptions: any other class
 * instance — a value object, a temporal value — is taken as immutable
 * and kept as it is, a `Map`'s keys and a `Set`'s members are kept by
 * identity, and an entity's `#private` fields take no trap, so what
 * they hold is stored and read as given.
 * A request is a frame and the frames
 * opened inside it: a command called in-process is part of its caller's
 * request, so the two read each other's objects, while each stages only
 * its own; `runInScope()` opens a frame of its own, which is a request
 * of its own. The framework's own bookkeeping — the request-end report,
 * a rollback's undo — reads the objects whatever frame runs it, since it
 * is synchronous and hands nothing to that frame.
 */
export class UnitOfWorkState
{
    public static readonly displayName: string = "UnitOfWorkState";

    // Every request-owned proxy any state made, with the state that made
    // it: an object already owned is never wrapped twice, and the gate
    // every verb starts with asks the owner whether the calling code may
    // use it.
    private static readonly OWNERS: WeakMap<object, UnitOfWorkState> = new WeakMap();

    // What the value copier asks about each object it meets, answered
    // from the owners every state shares.
    private static readonly OWNED_OBJECT_LOOKUP: OwnedObjectLookup = {
        ownershipOf: function(candidate: object): RequestOwnership
        {
            const owner = UnitOfWorkState.OWNERS.get(candidate);

            return owner === undefined ? "none" : owner.recordForProxy(candidate).heldAs;
        },
        requireUsable: function(candidate: object): void
        {
            UnitOfWorkState.requireUsableObject(candidate);
        },
    };

    // The key `console.log`, `Bun.inspect` and `util.inspect` look up to
    // render an object, so a proxy's empty target can carry the hook.
    private static readonly INSPECTION_HOOK_KEY: unique symbol = Symbol.for("nodejs.util.inspect.custom");

    /**
     * Where the state lives in the scope's instance store. The
     * `voltis.framework.` prefix cannot collide with the container's own
     * resolution keys (`modules/…#Class`, `constructor:…`, `factory:…`).
     */
    public static readonly STORE_KEY: string = "voltis.framework.UnitOfWork.state";

    public readonly identityMap: IdentityMap = new IdentityMap();
    public readonly stagedSet: StagedSet = new StagedSet();

    private readonly store: RequestScopedInstanceStore;

    // The store of the request this scope belongs to: its outermost
    // frame's, which is the scope's own store unless the scope was opened
    // inside another, as a command called in-process is.
    private readonly requestStore: RequestScopedInstanceStore;

    private readonly registry: PersistenceRegistry;
    private readonly scopeEndReporter: ScopeEndReporter;
    private readonly settings: UnitOfWorkSettings;
    private readonly pendingAfterCommitCallbacks: QueuedAfterCommitCallback[] = [];

    // One handler and one inspection hook for every object this scope
    // owns. Each object's record is found from its proxy's target, which
    // the traps are handed, and from the proxy, which `util.inspect`
    // hands the hook.
    private readonly ownershipHandler: ProxyHandler<object>;
    private readonly inspectionHook: InspectionHook;
    private readonly ownedObjectsByTarget: WeakMap<object, OwnedObjectRecord> = new WeakMap();
    private readonly ownedObjectsByProxy: WeakMap<object, OwnedObjectRecord> = new WeakMap();

    // The proxy this scope made for each object it owns, so a document or
    // a list read twice off a row is the same proxy both times.
    private readonly proxiesByOwnedObject: WeakMap<object, object> = new WeakMap();

    // The copy this scope handed out for each date an object it owns
    // holds, so a date read twice is the same date both times.
    private readonly handedOutDatesByHeldDate: WeakMap<Date, Date> = new WeakMap();

    // How each Map or Set this scope owns answers through its proxy, by the
    // proxy's target: a collection's methods need the collection itself.
    private readonly collectionAccessByTarget: WeakMap<object, OwnedCollectionAccess> = new WeakMap();

    // Above zero while the framework's own bookkeeping runs on this
    // scope's objects, from whatever frame runs it.
    private ownershipCheckLiftedDepth: number = 0;

    // The transactions this scope has staged or queued inside, each
    // given one commit listener that drops and reports what no commit
    // inside it took.
    private readonly transactionsDroppingUncommittedWork: WeakSet<TransactionSession> = new WeakSet();

    // The objects this scope first loaded inside each transaction, which
    // leave the identity map if it rolls back. Held weakly, so an object
    // a chunk() batch released stays collectable while the transaction
    // is open.
    private readonly entriesFirstLoadedIn: WeakMap<TransactionSession, WeakSet<TrackedObjectEntry>> = new WeakMap();

    // The objects whose rows this scope's commits deleted, each with the
    // place its row was deleted from, until a commit inserts a row for
    // one again: the refusals that meet one say so, and a repository of
    // another place refuses it as it refuses any object placed there.
    // Held weakly, keeping no object alive, and kept through clear(),
    // which leaves the rows deleted.
    private readonly placesDeletedByCommit: WeakMap<object, PersistencePlace> = new WeakMap();

    private ended: boolean = false;
    private hasLoggedTrackingWarning: boolean = false;

    // The latest planning/write/apply turn of each transaction, `null`
    // for commits outside any; callbacks run outside it.
    private readonly latestCommitTurns: Map<TransactionSession | null, Promise<void>> = new Map();

    // The entries a commit has planned and not yet finished with, which
    // no other commit takes meanwhile.
    private readonly entriesInFlight: Set<StagedEntry> = new Set();

    // The callbacks a commit captured with those entries, held as long.
    private readonly callbacksInFlight: Set<QueuedAfterCommitCallback> = new Set();

    private constructor(
        store: RequestScopedInstanceStore,
        requestStore: RequestScopedInstanceStore,
        registry: PersistenceRegistry,
        scopeEndReporter: ScopeEndReporter,
        settings: UnitOfWorkSettings
    )
    {
        this.store = store;
        this.requestStore = requestStore;
        this.registry = registry;
        this.scopeEndReporter = scopeEndReporter;
        this.settings = settings;
        this.ownershipHandler = this.createOwnershipHandler();
        this.inspectionHook = this.createInspectionHook();
    }

    /**
     * The state of a live store, created and registered on first use.
     * Synchronous from the lookup to the registration, so two first uses
     * in one request can never create two states. `requestStore` is the
     * store of the request the scope belongs to — `store` itself for a
     * scope that is its own request — and decides who may use the
     * objects the state hands out.
     */
    public static forStore(
        store: RequestScopedInstanceStore,
        requestStore: RequestScopedInstanceStore,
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

        const state = new UnitOfWorkState(store, requestStore, registry, scopeEndReporter, settings);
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
     * The store of the request a frame belongs to: its outermost frame's,
     * reached through each frame's `parentFrame`, so a command called
     * in-process belongs to its caller's request.
     */
    public static requestStoreOf(frame: RequestScopeFrame): RequestScopedInstanceStore
    {
        let outermostFrame = frame;

        while (outermostFrame.parentFrame !== null)
        {
            outermostFrame = outermostFrame.parentFrame;
        }

        return outermostFrame.requestScopedInstanceStore;
    }

    /**
     * Runs the framework's own synchronous bookkeeping on this scope's
     * objects — the request-end report, a rollback's undo — with the
     * ownership check lifted, since it may run from whatever frame ends
     * the scope or rolls a transaction back, and it hands nothing to that
     * frame. Synchronous only, so nothing else runs while the check is
     * lifted.
     */
    public runWithOwnershipCheckLifted(bookkeeping: () => undefined): void
    {
        this.ownershipCheckLiftedDepth += 1;

        try
        {
            bookkeeping();
        }
        finally
        {
            this.ownershipCheckLiftedDepth -= 1;
        }
    }

    /**
     * The object as its request owns it: a proxy that lets a read or a
     * write through only from a frame of this scope's request, or from
     * work that request ran outside its frame through `runOutside()`,
     * and refuses it everywhere else — so the object is usable only in
     * its own request. One already owned, by this scope or another,
     * comes back as it is, and an object this scope owns already comes
     * back as the same proxy. `entityName` is the class name a refusal
     * names, or `null` for a row; the table is read from the record the
     * registry holds, once the object is tracked.
     *
     * The proxy's target is an empty object with the same prototype — an
     * empty array, for an array, so `Array.isArray()` still holds — and
     * every trap passes to the object itself once the check allows it, so
     * a tool that reads a proxy's target directly instead of through its
     * traps — `console.log`, `Bun.inspect`, `util.inspect` — finds no
     * value there. The target carries only the inspection hook, which
     * renders the object where it may be used and names it otherwise.
     */
    public own<ObjectType extends object>(object: ObjectType, entityName: string | null): ObjectType
    {
        return this.wrapOwned(object, entityName, "object", null);
    }

    /**
     * A new row `make()` built, owned as `own()` owns a row, with the
     * table it was made for recorded: a row belongs to that table from
     * the start, so staging it through a repository of another table, or
     * through an aggregate repository, is refused, and so is
     * `persisted()` of it through a repository of another table.
     */
    public ownNewRow<RowType extends object>(row: RowType, table: TableDefinition): RowType
    {
        return this.wrapOwned(row, null, "object", table);
    }

    /**
     * A plain object, an array, a `Map` or a `Set` read off an object this
     * scope owns — a jsonb document, a list cell, a relation's rows, an
     * entity's collection — owned the same way, so it refuses any other
     * request as its owner does and keeps taking edits in its own; a value
     * assigned from it is copied, as any plain value is.
     */
    private ownReadValue(value: object): object
    {
        return this.wrapOwned(value, null, "value", null);
    }

    private wrapOwned<ObjectType extends object>(
        object: ObjectType,
        entityName: string | null,
        heldAs: OwnedObjectRecord["heldAs"],
        newRowTable: TableDefinition | null
    ): ObjectType
    {
        if (UnitOfWorkState.OWNERS.has(object))
        {
            return object;
        }

        const proxyMadeBefore = this.proxiesByOwnedObject.get(object);

        if (proxyMadeBefore !== undefined)
        {
            return proxyMadeBefore as ObjectType;
        }

        const prototype = Object.getPrototypeOf(object) as object | null;
        const target = Array.isArray(object) ? UnitOfWorkState.emptyArrayWith(prototype) : Object.create(prototype) as object;

        Object.defineProperty(target, UnitOfWorkState.INSPECTION_HOOK_KEY, {
            value: this.inspectionHook,
            enumerable: false,
            configurable: true,
        });

        const proxy = new Proxy(target, this.ownershipHandler);
        const record: OwnedObjectRecord = { ownedObject: object, proxy: proxy, entityName: entityName, heldAs: heldAs, newRowTable: newRowTable };

        UnitOfWorkState.OWNERS.set(proxy, this);
        this.ownedObjectsByTarget.set(target, record);
        this.ownedObjectsByProxy.set(proxy, record);
        this.proxiesByOwnedObject.set(object, proxy);

        if (object instanceof Map || object instanceof Set)
        {
            this.collectionAccessByTarget.set(target, new OwnedCollectionAccess(
                object,
                proxy,
                () => this.requireUsableHere(target),
                (value) => this.handOut(value, target),
                (value) => UnitOfWorkState.copyIn(value)
            ));
        }

        return proxy as ObjectType;
    }

    /** An empty array under `prototype`: the target an owned array's proxy needs. */
    private static emptyArrayWith(prototype: object | null): object
    {
        const emptyArray: unknown[] = [];

        if (prototype !== Array.prototype)
        {
            Object.setPrototypeOf(emptyArray, prototype);
        }

        return emptyArray;
    }

    /**
     * A value read off the owned object behind `holderTarget`, as the
     * calling code may hold it, so nothing mutable leaves the request
     * unowned: a plain object or an array — a jsonb document, a list
     * cell, an entity's collection — is handed out owned by this request,
     * at any depth, so it refuses any other request as its owner does and
     * keeps taking edits in its own, and so is a `Map` or a `Set`, whose
     * methods check the calling code on each call. A proxy cannot stand
     * in for a typed array or a date, so bytes are copied, and change
     * only by assigning a new value, and a `Date` is copied with setters
     * that write through to the held date (`handOutDate()`). An object
     * already owned, a primitive, the holder's own prototype — which
     * `__proto__` reads, and which every object of its class shares, so no
     * request owns it — and any other instance — a value object, a
     * temporal value — come back as they are.
     */
    private handOut(value: unknown, holderTarget: object): unknown
    {
        if (typeof value !== "object" || value === null || UnitOfWorkState.OWNERS.has(value))
        {
            return value;
        }

        // The proxy's target carries the holder's prototype, kept in step
        // with the holder's own.
        if (value === Reflect.getPrototypeOf(holderTarget))
        {
            return value;
        }

        if (ArrayBuffer.isView(value))
        {
            return OwnedValueCopier.copyOfBytes(value);
        }

        if (value instanceof ArrayBuffer)
        {
            return value.slice(0);
        }

        if (value instanceof Date)
        {
            return this.handOutDate(value, holderTarget);
        }

        const prototype: unknown = Object.getPrototypeOf(value);

        if (Array.isArray(value) || value instanceof Map || value instanceof Set || prototype === Object.prototype || prototype === null)
        {
            return this.ownReadValue(value);
        }

        return value;
    }

    /**
     * A date the owned object behind `holderTarget` holds, handed out as a
     * real `Date` whose setters write through to it once the calling code
     * may use the object, as any write to the object requires, and refuse
     * as the object would otherwise. The scope hands out one copy for each
     * held date, brought level with it each time, so a date read twice is
     * the same date and shows every edit made through it. The object is
     * held weakly, only to be named by a refusal, so a date kept once its
     * request has ended keeps alive the date it writes to, and nothing else
     * of the object.
     */
    private handOutDate(heldDate: Date, holderTarget: object): Date
    {
        const handedOutBefore = this.handedOutDatesByHeldDate.get(heldDate);

        if (handedOutBefore !== undefined)
        {
            return HandedOutDate.levelled(handedOutBefore);
        }

        const holderTargetReference = new WeakRef(holderTarget);
        const handedOut = HandedOutDate.of(heldDate, () =>
        {
            const refusalReason = this.ownershipRefusalReason();

            if (refusalReason === null)
            {
                return;
            }

            const heldTarget = holderTargetReference.deref();

            throw heldTarget === undefined
                ? new RequestOwnedObjectError(refusalReason, null, null)
                : this.ownershipRefusal(refusalReason, this.recordForTarget(heldTarget));
        });

        this.handedOutDatesByHeldDate.set(heldDate, handedOut);

        return handedOut;
    }

    /**
     * `value` as an object a request owns stores it, which is how a value
     * reaches one through a property — assigned, defined, passed to
     * `make()`, set in an entity's constructor: its plain objects, arrays
     * and bytes copied at any depth, a document or an array read off
     * another owned object included, so nothing the caller keeps, and
     * nothing code of another request holds, is the owned object's value.
     * A row or an entity the ORM hands out is kept, since it has an
     * identity, and refused with its own `RequestOwnedObjectError` where
     * the calling code may not use it. A `#private` field takes no trap,
     * so what an entity stores there is kept as given.
     */
    public static copyIn<ValueType>(value: ValueType): ValueType
    {
        return OwnedValueCopier.copyIn(value, UnitOfWorkState.OWNED_OBJECT_LOOKUP);
    }

    /**
     * A copy of `value` with nothing of any request in it, a `Map`'s keys
     * and a `Set`'s members aside, which are kept as they are — what
     * `copyOf()` hands back — read through the objects the ORM hands out,
     * in their own request. An entity loaded or built inside a live
     * request scope is refused with `UncopyableEntityError`; one loaded
     * or built outside any request scope, or built in a scope that has
     * ended, is kept as it is.
     */
    public static copyOut<ValueType>(value: ValueType): ValueType
    {
        return OwnedValueCopier.copyOut(value, UnitOfWorkState.OWNED_OBJECT_LOOKUP);
    }

    /**
     * Why an owned object may not be used from the calling code, or
     * `null` when it may. It is let through only from the request's own
     * work — a frame of the request, or work the request ran outside its
     * frame through `runOutside()` — and while the framework's own
     * bookkeeping runs. It is refused once the request has ended, from
     * another request's frame or `runOutside()` work, and from code no
     * request runs, such as a timer or a listener set at boot: that code
     * could carry the object's values anywhere, so it never reads them.
     */
    private ownershipRefusalReason(): RequestOwnedObjectReason | null
    {
        if (this.ownershipCheckLiftedDepth > 0)
        {
            return null;
        }

        if (this.hasRequestEnded())
        {
            return "request-ended";
        }

        const workingFrame = RequestScope.currentFrame() ?? RequestScope.frameLeftByRunOutside();

        if (workingFrame === null)
        {
            return "outside-request";
        }

        return UnitOfWorkState.requestStoreOf(workingFrame) === this.requestStore ? null : "other-request";
    }

    /** The one check every trap of an owned object makes, before it touches the object. */
    private requireUsableHere(target: object): void
    {
        const refusalReason = this.ownershipRefusalReason();

        if (refusalReason !== null)
        {
            throw this.ownershipRefusal(refusalReason, this.recordForTarget(target));
        }
    }

    /**
     * Refuses an object the ORM handed out to another request, or to a
     * request that has ended, with the object's own
     * `RequestOwnedObjectError`, before anything else looks at it. Every
     * verb that takes an object starts here, so a unit of work never
     * holds, changes or reads another request's object, whether a unit
     * of work tracks it or not. An object of the calling code's request,
     * and a plain object, pass.
     */
    public static requireUsableObject(candidate: object): void
    {
        const owner = UnitOfWorkState.OWNERS.get(candidate);

        if (owner === undefined)
        {
            return;
        }

        const refusalReason = owner.ownershipRefusalReason();

        if (refusalReason !== null)
        {
            throw owner.ownershipRefusal(refusalReason, owner.recordForProxy(candidate));
        }
    }

    /**
     * Refuses a plain object — one no repository handed out in a request:
     * a literal, a copy, a row read with the query builder or outside any
     * request scope, an entity built outside any request, or a domain
     * object that does not extend `Entity` — since the unit of work
     * tracks only objects that belong to their request, and a plain
     * object, once tracked, would be readable from any request. Refuses,
     * too, a value read off an object the request owns
     * (`refuseValueOfAnotherObject()`), which the request owns only as
     * part of that object.
     */
    private static requireRequestOwned(stagedObject: object, binding: PersistenceBinding): void
    {
        if (UnitOfWorkState.OWNERS.has(stagedObject))
        {
            UnitOfWorkState.refuseValueOfAnotherObject(stagedObject, binding.table);

            return;
        }

        // A domain object the database must hand a key to, but which
        // does not extend Entity, gets its own, more precise refusal:
        // extending Entity is also what makes one built in a request
        // belong to it.
        binding.requireInsertable(stagedObject);

        throw new UntrackedRowError(
            "not-request-owned",
            PersistedSubject.tableNameOf(binding.table),
            PersistedSubject.entityNameOf(stagedObject, binding.mapping)
        );
    }

    /**
     * Refuses a value read off an object the ORM handed out — a jsonb
     * document or a list cell of a row, a collection an entity holds —
     * with `UntrackedRowError` (`value-of-another-object`): the request
     * owns it as part of that object, which writes it, and never as a
     * row or an entity of its own. Staged through a repository whose
     * rows share its keys, it would be inserted as a row of that table,
     * and the columns the INSERT hands back written onto it, inside the
     * object it was read off. Any other object passes.
     */
    private static refuseValueOfAnotherObject(candidate: object, requestedTable: TableDefinition): void
    {
        const owner = UnitOfWorkState.OWNERS.get(candidate);

        if (owner !== undefined && owner.recordForProxy(candidate).heldAs === "value")
        {
            throw new UntrackedRowError("value-of-another-object", PersistedSubject.tableNameOf(requestedTable), null);
        }
    }

    /** The record of the object behind a proxy: every proxy `own()` makes has one. */
    private recordForProxy(proxy: object): OwnedObjectRecord
    {
        const record = this.ownedObjectsByProxy.get(proxy);

        if (record === undefined)
        {
            throw new Error("A request-owned proxy has no record: own() registers every proxy it makes.");
        }

        return record;
    }

    /** The record of the object behind a proxy's target: every target `own()` makes has one. */
    private recordForTarget(target: object): OwnedObjectRecord
    {
        const record = this.ownedObjectsByTarget.get(target);

        if (record === undefined)
        {
            throw new Error("A request-owned proxy's target has no record: own() registers every target it makes.");
        }

        return record;
    }

    /**
     * Whether the request this scope belongs to has ended: the scope's own
     * end when it is its request, and the request's store otherwise, so a
     * command called in-process leaves its objects to its caller until
     * the caller's request ends.
     */
    public hasRequestEnded(): boolean
    {
        return this.requestStore === this.store ? this.ended : this.requestStore.isDisposed;
    }

    private ownershipRefusal(reason: RequestOwnedObjectReason, ownedRecord: OwnedObjectRecord): RequestOwnedObjectError
    {
        return new RequestOwnedObjectError(reason, this.tableNameOf(ownedRecord), ownedRecord.entityName);
    }

    /** The table an owned object is written to, once the registry tracks it, or `null`. */
    private tableNameOf(ownedRecord: OwnedObjectRecord): string | null
    {
        const persistenceRecord = this.registry.recordFor(ownedRecord.proxy);

        return persistenceRecord === null ? null : PersistedSubject.tableNameOf(persistenceRecord.binding.table);
    }

    /**
     * The hook every target this scope makes carries. `Bun.inspect` calls
     * it on the target, `util.inspect` on the proxy; either way it renders
     * the object, by a copy of its own properties under its own
     * prototype, where the object may be used, and names it, with no
     * value, where it may not.
     */
    private createInspectionHook(): InspectionHook
    {
        const renderForInspection = (inspected: unknown, options: object, inspect: (value: unknown, options: object) => string): string =>
            this.renderForInspection(inspected, options, inspect);

        return function(this: unknown, _depth: number, options: object, inspect: (value: unknown, options: object) => string): string
        {
            return renderForInspection(this, options, inspect);
        };
    }

    /**
     * The placeholder that names an owned object, with no value, where the
     * calling code may not read it — `[a row of table 'posts', which
     * belongs to another request]` — or `null` where it may.
     */
    private refusalPlaceholderFor(ownedRecord: OwnedObjectRecord): string | null
    {
        const refusalReason = this.ownershipRefusalReason();

        if (refusalReason === null)
        {
            return null;
        }

        const subject = PersistedSubject.describeOwned(this.tableNameOf(ownedRecord), ownedRecord.entityName);

        switch (refusalReason)
        {
            case "other-request":
                return `[${subject}, which belongs to another request]`;
            case "outside-request":
                return `[${subject}, which belongs to a request this code runs outside]`;
            case "request-ended":
                return `[${subject}, whose request has ended]`;
        }
    }

    private renderForInspection(inspected: unknown, options: object, inspect: (value: unknown, options: object) => string): string
    {
        const ownedRecord = typeof inspected === "object" && inspected !== null
            ? this.ownedObjectsByTarget.get(inspected) ?? this.ownedObjectsByProxy.get(inspected) ?? null
            : null;

        if (ownedRecord === null)
        {
            return "[an object the ORM handed out]";
        }

        const refusalPlaceholder = this.refusalPlaceholderFor(ownedRecord);

        if (refusalPlaceholder !== null)
        {
            return refusalPlaceholder;
        }

        return inspect(UnitOfWorkState.copyForInspection(ownedRecord.ownedObject), options);
    }

    /**
     * A shallow copy of an owned object for the inspection hook to render
     * where the object may be used: a `Map` or a `Set` with its entries, any
     * other object with its own properties, under the object's prototype.
     */
    private static copyForInspection(ownedObject: object): object
    {
        const prototype = Object.getPrototypeOf(ownedObject) as object | null;

        if (ownedObject instanceof Map)
        {
            return Object.setPrototypeOf(new Map(ownedObject), prototype) as object;
        }

        if (ownedObject instanceof Set)
        {
            return Object.setPrototypeOf(new Set(ownedObject), prototype) as object;
        }

        return Object.assign(Object.create(prototype) as object, ownedObject);
    }

    /**
     * The traps an owned object's proxy runs: each checks the calling
     * frame, then does to the object what the operation asks, since the
     * proxy's target holds none of its values. Four reads are answered
     * without the refusal, and none hands out anything of the object
     * where it may not be read: the marker symbol, so code that must not
     * read the object outside its request can still tell it apart from a
     * plain value; the refusal symbol, which says whether the calling
     * code may read it and names it if not; the inspection hook, which
     * makes its own check; and `then`, which resolving a promise with the
     * object reads. `then` answers the object's own property only where
     * the object may be read, and `undefined` elsewhere, so a promise
     * that settles with it from another request, or after its own ended,
     * settles with the object and learns nothing of it. The prototype
     * is read from the target, which `own()` gives the object's own, so
     * `instanceof` and a class name read from the prototype work from any
     * frame; a change of prototype is checked and made on both. Freezing,
     * sealing or preventing extensions is refused even in the request:
     * the unit of work writes the object's key, version and times when a
     * commit applies. A `Map` or a `Set` answers a read through its
     * `OwnedCollectionAccess`, since its methods need the collection
     * itself. A value stored on the object is stored as
     * `copyIn()` hands it back, so the object keeps its own values: an
     * assignment to a data property arrives at the `defineProperty` trap
     * too, since the `set` trap passes the proxy on as the receiver, and
     * a setter's own writes arrive there in turn. A `#private` field
     * takes no trap at all.
     */
    private createOwnershipHandler(): ProxyHandler<object>
    {
        const requireUsableHere = (target: object): void => this.requireUsableHere(target);
        const isUsableHere = (): boolean => this.ownershipRefusalReason() === null;
        const handOut = (value: unknown, holderTarget: object): unknown => this.handOut(value, holderTarget);
        const takeIn = (value: unknown): unknown => UnitOfWorkState.copyIn(value);
        const ownedObjectOf = (target: object): object => this.recordForTarget(target).ownedObject;
        const collectionAccessOf = (target: object): OwnedCollectionAccess | undefined => this.collectionAccessByTarget.get(target);
        const refusalPlaceholderOf = (target: object): string | null => this.refusalPlaceholderFor(this.recordForTarget(target));

        return {
            get: function(target, property, receiver)
            {
                if (property === RequestOwnedObjectMarker.KEY)
                {
                    return true;
                }

                if (property === RequestOwnedObjectMarker.REFUSAL_KEY)
                {
                    return refusalPlaceholderOf(target);
                }

                if (property === UnitOfWorkState.INSPECTION_HOOK_KEY)
                {
                    return Reflect.get(target, property);
                }

                if (property === "then")
                {
                    return isUsableHere() ? Reflect.get(ownedObjectOf(target), property, receiver) : undefined;
                }

                requireUsableHere(target);

                const collectionAccess = collectionAccessOf(target);

                return collectionAccess === undefined
                    ? handOut(Reflect.get(ownedObjectOf(target), property, receiver), target)
                    : collectionAccess.memberNamed(property);
            },
            set: function(target, property, value, receiver)
            {
                requireUsableHere(target);

                return Reflect.set(ownedObjectOf(target), property, value, receiver);
            },
            has: function(target, property)
            {
                if (property === RequestOwnedObjectMarker.KEY)
                {
                    return true;
                }

                requireUsableHere(target);

                return Reflect.has(ownedObjectOf(target), property);
            },
            deleteProperty: function(target, property)
            {
                requireUsableHere(target);

                return Reflect.deleteProperty(ownedObjectOf(target), property);
            },
            defineProperty: function(target, property, descriptor)
            {
                requireUsableHere(target);

                const storedDescriptor = "value" in descriptor ? { ...descriptor, value: takeIn(descriptor.value) } : descriptor;

                return Reflect.defineProperty(ownedObjectOf(target), property, storedDescriptor);
            },
            ownKeys: function(target)
            {
                requireUsableHere(target);

                return Reflect.ownKeys(ownedObjectOf(target));
            },
            getOwnPropertyDescriptor: function(target, property)
            {
                requireUsableHere(target);

                const descriptor = Reflect.getOwnPropertyDescriptor(ownedObjectOf(target), property);

                return descriptor !== undefined && "value" in descriptor ? { ...descriptor, value: handOut(descriptor.value, target) } : descriptor;
            },
            setPrototypeOf: function(target, prototype)
            {
                requireUsableHere(target);

                return Reflect.setPrototypeOf(ownedObjectOf(target), prototype) && Reflect.setPrototypeOf(target, prototype);
            },
            isExtensible: function(target)
            {
                requireUsableHere(target);

                return Reflect.isExtensible(target);
            },
            preventExtensions: function(target)
            {
                requireUsableHere(target);

                throw new TypeError(
                    "An object the ORM hands out cannot be frozen, sealed or made non-extensible: the unit of work " +
                    "writes its key, its version and its times when a commit applies. Freeze a copy instead: " +
                    "Object.freeze({ ...object })."
                );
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
     * and whether the row is retired. An object loaded the first time
     * inside a transaction open on its table's connection leaves the
     * identity map if that transaction itself rolls back
     * (`entriesFirstLoadedInTransactionOf()`). Synchronous from the
     * lookup to the recording, so two reads of one row resolving
     * together still share one object.
     */
    public trackLoaded(binding: PersistenceBinding, key: RecordedKey, storedRow: DatabaseRow, materialise: () => object): object
    {
        const trackedObject = this.identityMap.objectFor(binding, key.normalised, () =>
        {
            // Found, with its undo registered, before the object is
            // tracked, as the journal requires.
            const entriesFirstLoadedInTransaction = this.entriesFirstLoadedInTransactionOf(binding);
            const materialisedObject = materialise();
            const loadedObject = this.own(materialisedObject, PersistedSubject.entityNameOf(materialisedObject, binding.mapping));
            const entry = {
                trackedObject: loadedObject,
                record: {
                    owner: this,
                    binding: binding,
                    key: key,
                    snapshot: WriteShapeSnapshot.captureStored(ManagedCellReader.snapshotShape(binding, binding.readWriteShape(loadedObject), storedRow), storedRow),
                    ownedChildren: PartMembership.childrenOf(binding, loadedObject),
                    isRetired: ManagedCellReader.isRetired(binding, storedRow),
                },
            };

            this.registry.register(entry);
            TrackingCapture.noteTracked(this.identityMap, binding, key.normalised, entry);
            entriesFirstLoadedInTransaction?.add(entry);

            return entry;
        });

        this.warnIfTrackingTooManyObjects();

        return trackedObject;
    }

    /**
     * The row a relation load reads a tracked object's cells from, to
     * find its related rows by what it holds, unsaved edits included:
     * the object itself, unless it still holds, as loaded, a cell the
     * driver could not decode whole — an array with explicit bounds, a
     * document it stripped a key from. Then a row of its columns as it
     * holds them, each such cell as its snapshot, which carries the
     * server's text (`DecodedServerText`). An object this scope does not
     * track is read as it is.
     */
    public storedCellsOf(persistedObject: object): object
    {
        const record = this.registry.recordFor(persistedObject);

        if (record === null || record.owner !== this)
        {
            return persistedObject;
        }

        const storedCells = new Map<string, DatabaseValue>();

        for (const [columnPropertyName, snapshotCell] of Object.entries(record.snapshot))
        {
            if (DecodedServerText.serverTextOf(snapshotCell) !== null
                && DomainBridge.valuesEqual(Reflect.get(persistedObject, columnPropertyName), snapshotCell))
            {
                storedCells.set(columnPropertyName, snapshotCell);
            }
        }

        if (storedCells.size === 0)
        {
            return persistedObject;
        }

        return Object.fromEntries(Object.keys(record.snapshot).map((columnPropertyName) => [
            columnPropertyName,
            storedCells.get(columnPropertyName) ?? (Reflect.get(persistedObject, columnPropertyName) as DatabaseValue),
        ]));
    }

    /**
     * The objects this scope has first loaded inside the transaction a
     * read of `binding`'s table runs in — the one open on the table's
     * connection, which the read joins — or `null` when none is open
     * there, a read inside a transaction on another connection only
     * included. The first object loaded inside a transaction registers
     * the undo that lets them all go if the transaction itself rolls
     * back, an attempt before a retry included, so the next read of
     * each row builds a fresh object from what the database holds then,
     * rather than handing back one the undone work edited. An object no
     * read inside the transaction first loaded — one this scope held
     * when the transaction began, or one other work of the request
     * loaded meanwhile outside it — is not among them: it stays, with
     * whatever the work changed on it. A savepoint scope's rollback lets
     * none go.
     */
    private entriesFirstLoadedInTransactionOf(binding: PersistenceBinding): WeakSet<TrackedObjectEntry> | null
    {
        if (TransactionScope.innermostActiveSession() === null)
        {
            return null;
        }

        const session = TransactionScope.activeSessionFor(TableConnection.nameOf(binding.table));

        if (session === null)
        {
            return null;
        }

        const heldEntries = this.entriesFirstLoadedIn.get(session);

        if (heldEntries !== undefined)
        {
            return heldEntries;
        }

        const firstLoadedEntries = new WeakSet<TrackedObjectEntry>();

        RollbackJournal.forTransaction(session, this).recordForTransaction(() =>
        {
            this.identityMap.forgetEntriesWhere((trackedEntry) => firstLoadedEntries.has(trackedEntry));
        });
        this.entriesFirstLoadedIn.set(session, firstLoadedEntries);

        return firstLoadedEntries;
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
            snapshot: WriteShapeSnapshot.captureStored(ManagedCellReader.snapshotShape(binding, binding.readWriteShape(heldObject), storedRow), storedRow),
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
        this.applyStagingChange(stagedObject, binding, (session) => this.stagedSet.stage(stagedObject, binding, session));
    }

    /**
     * Stages an object's removal — a retirement on a table with the
     * `softDeletes` option, a DELETE on any other — or drops a new
     * object's staged insert.
     */
    public remove(stagedObject: object, binding: PersistenceBinding): void
    {
        const persistence = this.classify(stagedObject, binding).persistence;

        this.applyStagingChange(stagedObject, binding, (session) => this.stagedSet.remove(stagedObject, binding, persistence, session));
    }

    /** Stages an object's hard DELETE on any table, or drops a new object's staged insert. */
    public hardDelete(stagedObject: object, binding: PersistenceBinding): void
    {
        const persistence = this.classify(stagedObject, binding).persistence;

        this.applyStagingChange(stagedObject, binding, (session) => this.stagedSet.hardDelete(stagedObject, binding, persistence, session));
    }

    /** Stages a tracked object's restore: a save with its retirement cleared. */
    public restore(stagedObject: object, binding: PersistenceBinding): void
    {
        const persistence = this.classify(stagedObject, binding).persistence;

        this.applyStagingChange(stagedObject, binding, (session) => this.stagedSet.restore(stagedObject, binding, persistence, session));
    }

    /**
     * Makes a change to the staged set as the transaction it belongs to
     * owns it: the transaction open on the object's own connection, the
     * only one a commit could write the object into. The entry the change
     * leaves is tagged with that transaction; a rollback of the work that
     * made the change puts back the entry the object held before, unless
     * a commit has taken the change since; and the transaction's COMMIT
     * drops and reports whatever no commit inside it took. The undo is
     * registered before the change, as the journal requires, so a change
     * from a scope that has already rolled back is refused and never
     * made, and so is one from work a transaction on the object's
     * connection left running once it settled (`TransactionSettledError`).
     * With no transaction around the calling code on the object's
     * connection — outside any, or inside one on another connection only
     * — the change is made as it is, and waits for the next commit.
     */
    private applyStagingChange(stagedObject: object, binding: PersistenceBinding, change: (session: TransactionSession | null) => void): void
    {
        const session = UnitOfWorkState.transactionOnConnectionOf(binding);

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
        this.registerUncommittedWorkDrop(session);

        change(session);

        entryAfter = this.stagedSet.entryFor(stagedObject);
    }

    /**
     * The transaction a change for an object belongs to: the one the
     * calling code runs in on the connection the object is written
     * through, or `null`; refused once it has settled
     * (`requireUnsettledTransaction()`). With no transaction around the
     * calling code at all — the common case — there is nothing to look
     * up, so the connection's name is resolved only inside one.
     */
    private static transactionOnConnectionOf(binding: PersistenceBinding): TransactionSession | null
    {
        if (TransactionScope.innermostSession() === null)
        {
            return null;
        }

        return UnitOfWorkState.requireUnsettledTransaction(TransactionScope.sessionFor(TableConnection.nameOf(binding.table)));
    }

    /**
     * `session`, the transaction a change to the unit of work would
     * belong to — a staging, `unstage()`, `discard()`, `afterCommit()`
     * or a `commit()` — unless it has settled, from the moment it began
     * to: the calling code is then work the transaction started and did
     * not await, and the change is refused with `TransactionSettledError`
     * (`unit-of-work change`) before it is made, as one from a
     * rolled-back savepoint scope's work is. Let through, the change
     * would join the request's unit of work, and a commit — from that
     * work, or a later one — would write what is staged, or run what is
     * queued, outside the transaction, after a rollback too.
     */
    private static requireUnsettledTransaction(session: TransactionSession | null): TransactionSession | null
    {
        const settledOutcome = session?.settledOutcome ?? null;

        if (session === null || settledOutcome === null)
        {
            return session;
        }

        throw new TransactionSettledError(session.connectionName, settledOutcome, "unit-of-work change");
    }

    /**
     * Refuses, before any SQL, a commit from work a transaction started
     * and did not await, once that transaction has begun to settle, as
     * the staging verbs, `discard()` and `afterCommit()` refuse such
     * work: a commit that writes, when the transaction the calling code
     * runs in on the connection its writes go through is that one; and
     * a commit with nothing to write, when it would hand on callbacks or
     * events (`handsOnEvents`) and that transaction is the innermost one
     * the calling code runs in. Let through, the commit would run outside
     * the transaction — on a pooled connection, after its rollback too —
     * writing what the transaction's work staged and running what it
     * queued. A commit that hands on nothing and writes nothing changes
     * nothing outside the scope, and passes.
     */
    public requireCommitOutsideSettledTransaction(plan: CommitPlan, handsOnEvents: boolean): void
    {
        if (plan.outcome === "writes")
        {
            UnitOfWorkState.requireUnsettledTransaction(TransactionScope.sessionFor(plan.connectionName));

            return;
        }

        if (this.pendingAfterCommitCallbacks.length > 0 || handsOnEvents)
        {
            UnitOfWorkState.requireUnsettledTransaction(TransactionScope.innermostSession());
        }
    }

    /**
     * The staged entries a commit from the calling code may take: those
     * staged outside any transaction, and those staged inside a
     * transaction the calling code runs in. An entry staged inside a
     * transaction the calling code does not run in — work started beside
     * it, such as a `Promise.all` sibling — belongs to that transaction:
     * its own commit takes it, and its COMMIT drops what no commit took.
     * Taken from outside, it would be written on another connection and
     * stand after the transaction rolled back. An entry another commit is
     * writing (`whileCommitting()`) is left to it.
     */
    public entriesAvailableToCommit(): readonly StagedEntry[]
    {
        const stagedEntries = this.entriesInFlight.size === 0
            ? this.stagedSet.entries()
            : this.stagedSet.entries().filter((stagedEntry) => this.entriesInFlight.has(stagedEntry) === false);

        if (stagedEntries.every((stagedEntry) => stagedEntry.transactionSession === null))
        {
            return stagedEntries;
        }

        const runningSessions = new Set(TransactionScope.currentMap().values());

        return stagedEntries.filter((stagedEntry) => stagedEntry.transactionSession === null || runningSessions.has(stagedEntry.transactionSession));
    }

    /**
     * Runs a commit's writes with the entries it planned held for it, so
     * a commit of another transaction running meanwhile does not plan
     * them too. Held from this synchronous call, the one its planning
     * ran in, until the writes are done, whether they stood or failed:
     * a failed commit's entries are still staged, for a later commit.
     * The callbacks it captured are held beside them, so neither is
     * reported as left behind when the scope ends while the commit runs:
     * the commit answers for them, its refusal counting them, or a
     * failure of its own propagating.
     */
    public async whileCommitting<ReturnType>(
        committedEntries: readonly StagedEntry[],
        capturedCallbacks: readonly QueuedAfterCommitCallback[],
        writes: () => Promise<ReturnType>
    ): Promise<ReturnType>
    {
        for (const committedEntry of committedEntries)
        {
            this.entriesInFlight.add(committedEntry);
        }

        for (const capturedCallback of capturedCallbacks)
        {
            this.callbacksInFlight.add(capturedCallback);
        }

        try
        {
            return await writes();
        }
        finally
        {
            for (const committedEntry of committedEntries)
            {
                this.entriesInFlight.delete(committedEntry);
            }

            for (const capturedCallback of capturedCallbacks)
            {
                this.callbacksInFlight.delete(capturedCallback);
            }
        }
    }

    /** The staged entries no running commit is writing. */
    public stagedEntriesNoCommitIsWriting(): readonly StagedEntry[]
    {
        return this.stagedSet.entries().filter((stagedEntry) => this.entriesInFlight.has(stagedEntry) === false);
    }

    /** How many waiting callbacks no running commit has captured. */
    public get waitingCallbackCountNoCommitHolds(): number
    {
        return this.pendingAfterCommitCallbacks.filter((queuedCallback) => this.callbacksInFlight.has(queuedCallback) === false).length;
    }

    /**
     * The waiting callbacks a commit from the calling code may take, by
     * the rule {@link entriesAvailableToCommit} gives for entries: those
     * queued outside any transaction, and those queued inside one the
     * calling code runs in.
     */
    private callbacksAvailableToCommit(): readonly QueuedAfterCommitCallback[]
    {
        if (this.pendingAfterCommitCallbacks.every((queuedCallback) => queuedCallback.transactionSession === null))
        {
            return this.pendingAfterCommitCallbacks;
        }

        const runningSessions = new Set(TransactionScope.currentMap().values());

        return this.pendingAfterCommitCallbacks.filter(
            (queuedCallback) => queuedCallback.transactionSession === null || runningSessions.has(queuedCallback.transactionSession)
        );
    }

    /**
     * Registers, once per transaction, the listener that runs when its
     * COMMIT is sent: what this scope staged or queued inside the
     * transaction and no commit inside it took is dropped — a later
     * commit must not write it outside the transaction it belongs to —
     * and reported. A rollback drops the listener unrun, with the work.
     */
    private registerUncommittedWorkDrop(session: TransactionSession): void
    {
        if (this.transactionsDroppingUncommittedWork.has(session))
        {
            return;
        }

        session.registerCommitListener((outcome) =>
        {
            this.dropUncommittedWork(session, outcome);

            return undefined;
        });
        this.transactionsDroppingUncommittedWork.add(session);
    }

    /**
     * Drops what this scope staged or queued inside `session`'s
     * transaction that no commit inside it took, and reports it. Once the
     * scope has ended there is nothing left to drop: its end emptied the
     * staged set and the callback queue.
     */
    private dropUncommittedWork(session: TransactionSession, outcome: TransactionCommitOutcome): void
    {
        const droppedEntries = this.stagedSet.entriesStagedIn(session);

        for (const droppedEntry of droppedEntries)
        {
            this.stagedSet.unstageEntry(droppedEntry);
        }

        const callbacksKept = this.pendingAfterCommitCallbacks.filter((queuedCallback) => queuedCallback.transactionSession !== session);
        const droppedCallbackCount = this.pendingAfterCommitCallbacks.length - callbacksKept.length;

        this.pendingAfterCommitCallbacks.splice(0, this.pendingAfterCommitCallbacks.length, ...callbacksKept);
        TransactionEndReporter.report(session.connectionName, session.beginModes.readOnly, outcome, droppedEntries, droppedCallbackCount);
    }

    /**
     * Takes an object out of the next commit; it stays tracked. Refused,
     * as staging it is, for another request's object, and for one another
     * unit of work of this request tracks; and, when the object is
     * staged, from work a transaction on its connection left running
     * once it settled. Inside a transaction on the object's connection, a
     * rollback of the work that unstaged it stages it again as it was.
     */
    public unstage(stagedObject: object): void
    {
        UnitOfWorkState.requireUsableObject(stagedObject);

        const trackedEntry = this.registry.entryFor(stagedObject);

        if (trackedEntry !== null)
        {
            UnitOfWorkState.requireOwnedBy(stagedObject, trackedEntry.record, this);
        }

        const stagedEntry = this.stagedSet.entryFor(stagedObject);

        if (stagedEntry === null)
        {
            return;
        }

        this.applyStagingChange(stagedObject, stagedEntry.binding, () => this.stagedSet.unstage(stagedObject));
    }

    /**
     * Records that a commit of this scope deleted an object's row, and
     * the place the row was deleted from: its table, and the mapping the
     * object was tracked as there. The commit's apply records it as the
     * object stops being tracked; a rollback that undoes the deletion
     * withdraws it, and so does a later commit that inserts the object's
     * row again.
     */
    public recordDeletedByCommit(deletedObject: object, place: PersistencePlace): void
    {
        this.placesDeletedByCommit.set(deletedObject, { mapping: place.mapping, table: place.table });
    }

    public withdrawDeletedByCommit(persistedObject: object): void
    {
        this.placesDeletedByCommit.delete(persistedObject);
    }

    /** Whether a commit of this scope deleted the object's row, which no commit has inserted again since. */
    public wasDeletedByCommit(persistedObject: object): boolean
    {
        return this.placesDeletedByCommit.has(persistedObject);
    }

    /**
     * The place a commit of this scope deleted the object's row from,
     * while no commit has inserted it again since; `null` otherwise.
     */
    public placeDeletedByCommit(persistedObject: object): PersistencePlace | null
    {
        return this.placesDeletedByCommit.get(persistedObject) ?? null;
    }

    /**
     * Serialises planning, writes and memory application in call order
     * among the commits of one transaction — `transactionSession`, the
     * one the calling code runs in — or, for `null`, among the commits
     * outside any. Commits of different transactions never wait for each
     * other here: one blocked on a row lock the other holds would wait
     * on a transaction Postgres sees as idle, a cycle its deadlock
     * detector cannot see, so their waits are left to the server, and
     * `whileCommitting()` keeps them from writing the same entries. The
     * caller runs callbacks after this turn ends, so one can await
     * another commit without waiting on itself.
     */
    public async commitInTurn<ReturnType>(transactionSession: TransactionSession | null, commitWork: () => Promise<ReturnType>): Promise<ReturnType>
    {
        const previousTurn = this.latestCommitTurns.get(transactionSession) ?? null;
        const currentTurn = Promise.withResolvers<void>();

        this.latestCommitTurns.set(transactionSession, currentTurn.promise);

        try
        {
            if (previousTurn !== null)
            {
                await previousTurn;
            }

            return await commitWork();
        }
        finally
        {
            // A failed turn releases the next one; its caller owns the failure.
            currentTurn.resolve();

            if (this.latestCommitTurns.get(transactionSession) === currentTurn.promise)
            {
                this.latestCommitTurns.delete(transactionSession);
            }
        }
    }

    /**
     * Queues a callback for a successful commit planned after this call.
     * Inside a transaction (`surroundingSession`, the innermost one the calling
     * code runs in), it belongs to the work that queued it: if a
     * rollback undoes that work before a commit takes the callback, the
     * callback is withdrawn, so a retried attempt that queues it again
     * runs it once; and if the transaction's COMMIT is sent with no
     * commit inside having taken it, it is dropped and reported there,
     * never run by a later commit. From work that transaction left
     * running once it settled, the callback is refused, and nothing is
     * queued.
     */
    public queueAfterCommit(callback: TransactionHook, surroundingSession: TransactionSession | null): void
    {
        const owningSession = UnitOfWorkState.requireUnsettledTransaction(surroundingSession);
        const queuedCallback: QueuedAfterCommitCallback = { callback: callback, transactionSession: owningSession };

        if (owningSession !== null)
        {
            // Registered before the callback is queued: a scope that has
            // already rolled back refuses the registration, and then
            // nothing is queued.
            RollbackJournal.forTransaction(owningSession, this).record(() =>
            {
                this.withdrawAfterCommit(queuedCallback);
            });
            this.registerUncommittedWorkDrop(owningSession);
        }

        this.pendingAfterCommitCallbacks.push(queuedCallback);
    }

    /** How many callbacks queued with `afterCommit()` wait for the next commit. */
    public get waitingAfterCommitCallbackCount(): number
    {
        return this.pendingAfterCommitCallbacks.length;
    }

    /** Captures eligible entries at planning time without taking them from the queue. */
    public captureAfterCommitCallbacks(): readonly QueuedAfterCommitCallback[]
    {
        return [...this.callbacksAvailableToCommit()];
    }

    /**
     * Takes only the captured entries still queued, in their captured
     * order. Later callbacks wait for another commit; one withdrawn by
     * a rollback or discard stays withdrawn. Until taken, captured
     * entries stay queued so a definite write failure leaves them there.
     */
    public takeAfterCommitCallbacks(capturedCallbacks: readonly QueuedAfterCommitCallback[]): readonly TransactionHook[]
    {
        const waitingCallbacks = new Set(this.pendingAfterCommitCallbacks);
        const callbacksTaken = capturedCallbacks.filter((queuedCallback) => waitingCallbacks.has(queuedCallback));

        if (callbacksTaken.length > 0)
        {
            const takenEntries = new Set(callbacksTaken);
            const callbacksLeft = this.pendingAfterCommitCallbacks.filter((queuedCallback) => takenEntries.has(queuedCallback) === false);

            this.pendingAfterCommitCallbacks.splice(0, this.pendingAfterCommitCallbacks.length, ...callbacksLeft);
        }

        return callbacksTaken.map((queuedCallback) => queuedCallback.callback);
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
     * one again writes it. Inside a transaction, a rollback of the work
     * that discarded puts back what it dropped, as a rollback of a
     * staging change does: each write, if the transaction open on its
     * object's connection rolls back, and the callbacks, if the innermost
     * transaction does, as they belong to it. From work a transaction
     * left running once it settled, a discard that finds a write on that
     * transaction's connection, or a callback when it is the innermost,
     * is refused, and drops nothing.
     */
    public discard(): void
    {
        this.recordDiscardUndo(this.stagedSet.entries(), [...this.pendingAfterCommitCallbacks]);
        this.stagedSet.clear();
        this.pendingAfterCommitCallbacks.length = 0;
    }

    /**
     * Registers, before `discard()` drops anything, the undos that put
     * back what it drops: one per transaction the writes belong to, and
     * one for the callbacks. An undo puts back only what has not come
     * back since — an object staged again keeps its fresh entry — and
     * puts the callbacks ahead of any queued later, as they were queued
     * first. Every transaction is found before any undo is registered,
     * so a discard from work a settled transaction left running is
     * refused with no undo registered and nothing dropped.
     */
    private recordDiscardUndo(droppedEntries: readonly StagedEntry[], droppedCallbacks: readonly QueuedAfterCommitCallback[]): void
    {
        const droppedEntriesBySession = new Map<TransactionSession, StagedEntry[]>();

        for (const droppedEntry of droppedEntries)
        {
            const session = UnitOfWorkState.transactionOnConnectionOf(droppedEntry.binding);

            if (session !== null)
            {
                droppedEntriesBySession.set(session, [...(droppedEntriesBySession.get(session) ?? []), droppedEntry]);
            }
        }

        const callbackSession = droppedCallbacks.length > 0
            ? UnitOfWorkState.requireUnsettledTransaction(TransactionScope.innermostSession())
            : null;

        for (const [session, sessionEntries] of droppedEntriesBySession)
        {
            RollbackJournal.forTransaction(session, this).record(() =>
            {
                for (const droppedEntry of sessionEntries)
                {
                    this.stagedSet.revertEntry(droppedEntry.stagedObject, null, droppedEntry);
                }
            });
        }

        if (callbackSession !== null)
        {
            RollbackJournal.forTransaction(callbackSession, this).record(() =>
            {
                const callbacksToRestore = droppedCallbacks.filter((queuedCallback) => this.pendingAfterCommitCallbacks.includes(queuedCallback) === false);

                this.pendingAfterCommitCallbacks.unshift(...callbacksToRestore);
            });
        }
    }

    /**
     * Drops the identity map, for a long loop that loads and commits in
     * batches: the request stops holding the objects it loaded, so a row
     * read again builds a new object. An object the loop keeps keeps its
     * record, so staging it again still writes an UPDATE of its changes;
     * a commit that would write its row through the new object too is
     * refused. `clear()` itself is refused while writes are staged: the
     * staged set holds their objects until a commit, so clearing would
     * let none of them go. The callbacks waiting for the next commit stay
     * queued for it; `discard()` is what drops them.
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
        try
        {
            this.runWithOwnershipCheckLifted(() =>
            {
                this.scopeEndReporter.report(this, outcome);
            });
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
     * holds for a tracked one. Refuses, in this order:
     *  - another request's object, or one whose request has ended, with
     *    its own `RequestOwnedObjectError`;
     *  - a plain object, which no repository handed out in a request
     *    (`not-request-owned`), and a value read off an object the ORM
     *    handed out (`value-of-another-object`);
     *  - an object another unit of work of this request tracks;
     *  - one this scope places somewhere other than the binding names —
     *    tracks there, has staged there, or a commit of it deleted the
     *    row of there — and a row `make()` made for somewhere else:
     *    `other-table` when it belongs to another table, naming both,
     *    and `tracked-elsewhere` when to another mapping of this one;
     *  - an untracked object that already holds a key only the database
     *    could have given it, as `deleted-by-commit` when a commit of
     *    this scope deleted its row, since such a key cannot be inserted
     *    again.
     */
    public classify(stagedObject: object, binding: PersistenceBinding): StagingClassification
    {
        UnitOfWorkState.requireUsableObject(stagedObject);
        UnitOfWorkState.requireRequestOwned(stagedObject, binding);

        const trackedEntry = this.registry.entryFor(stagedObject);

        if (trackedEntry !== null)
        {
            this.requireOwnEntry(stagedObject, trackedEntry, binding);

            return { persistence: "tracked", entry: trackedEntry };
        }

        this.requireUntrackedPlacedAt(stagedObject, binding);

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
     * (`deleted-by-commit`) — and, as at staging, for another request's
     * object, a value read off an object the ORM handed out, one another
     * unit of work of this request tracks, or one this scope places, or
     * `make()` made, somewhere other than the binding names.
     */
    public requireTrackedEntry(trackedObject: object, binding: PersistenceBinding): TrackedObjectEntry
    {
        UnitOfWorkState.requireUsableObject(trackedObject);

        const trackedEntry = this.registry.entryFor(trackedObject);

        if (trackedEntry === null)
        {
            UnitOfWorkState.refuseValueOfAnotherObject(trackedObject, binding.table);
            this.requireUntrackedPlacedAt(trackedObject, binding);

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
     * where every tracked object is another scope's. Another request's
     * object never reaches this check: `requireUsableObject()` refuses it
     * first, so what is refused here is an object another unit of work
     * of the same request tracks — a command called in-process, or its
     * caller — or, with `askingState` `null`, a request's own tracked
     * object given to `load()` by work the request runs outside its
     * frame through `RequestScope.runOutside()`, where no unit of work is
     * active and `requireUsableObject()` lets the request's objects pass.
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
     * Refuses, for a call that takes an object as a row of `table` —
     * `persisted()`, which hands it back typed as one, and `load()`,
     * which sets its relations — an object the unit of work places
     * anywhere else: where `record` places it, under another table or as
     * an aggregate repository's entity; or, untracked, where
     * `askingState`, the calling code's scope, places it — the binding it
     * is staged under, the place a commit of it deleted the object's row
     * from — or where `make()` made it. Refused as at staging, with
     * `other-table` or `tracked-elsewhere`, and a value read off an
     * object the ORM handed out with `value-of-another-object`. An
     * object placed nowhere passes, for the caller to judge; outside any
     * scope (`askingState` `null`) only the record and `make()` place one.
     */
    public static requireRowOf(
        persistedObject: object,
        record: PersistenceRecord | null,
        table: TableDefinition,
        askingState: UnitOfWorkState | null
    ): void
    {
        UnitOfWorkState.refuseValueOfAnotherObject(persistedObject, table);

        const knownPlace = record?.binding
            ?? (askingState === null ? UnitOfWorkState.placeOfNewRow(persistedObject) : askingState.placeOfUntracked(persistedObject));

        if (knownPlace !== null)
        {
            UnitOfWorkState.requireSameDestination(persistedObject, knownPlace, { mapping: "row", table: table });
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

    /**
     * Refuses an object this scope does not track but places elsewhere
     * than `binding` names (`placeOfUntracked()`), as
     * `requireSameDestination()` does; an object placed nowhere passes.
     */
    private requireUntrackedPlacedAt(persistedObject: object, binding: PersistencePlace): void
    {
        const knownPlace = this.placeOfUntracked(persistedObject);

        if (knownPlace !== null)
        {
            UnitOfWorkState.requireSameDestination(persistedObject, knownPlace, binding);
        }
    }

    /**
     * Where this scope places an object it does not track: the binding
     * it is staged under, the place a commit of this scope deleted its
     * row from, or, for a row `make()` made, the table it was made for;
     * `null` for an object placed nowhere yet. Staging checks each of
     * them, so an object staged again agrees with the place it had.
     */
    private placeOfUntracked(persistedObject: object): PersistencePlace | null
    {
        return this.stagedSet.bindingFor(persistedObject)
            ?? this.placesDeletedByCommit.get(persistedObject)
            ?? UnitOfWorkState.placeOfNewRow(persistedObject);
    }

    /**
     * The place of a row `make()` made — a row of the table it was made
     * for — read from the record of whichever scope of the request owns
     * it, so a row a command made in-process is placed for its caller
     * too; `null` for any other object.
     */
    private static placeOfNewRow(candidate: object): PersistencePlace | null
    {
        const owner = UnitOfWorkState.OWNERS.get(candidate);
        const newRowTable = owner === undefined ? null : owner.recordForProxy(candidate).newRowTable;

        return newRowTable === null ? null : { mapping: "row", table: newRowTable };
    }

    /**
     * Refuses an object the unit of work places at `knownPlace` — where
     * this request loaded, staged or made it, or a commit of it deleted
     * its row — when the call asks for another place: as `other-table`
     * when the object belongs to another table, naming both, and as
     * `tracked-elsewhere` when it belongs to the table asked for under
     * another mapping, such as a row where an aggregate's root is asked
     * for. Either names the object by its own mapping: a row as a row,
     * and an entity by its class.
     */
    private static requireSameDestination(
        stagedObject: object,
        knownPlace: PersistencePlace,
        requestedPlace: PersistencePlace
    ): void
    {
        if (knownPlace.mapping === requestedPlace.mapping && knownPlace.table === requestedPlace.table)
        {
            return;
        }

        if (knownPlace.table !== requestedPlace.table)
        {
            throw new UntrackedRowError(
                "other-table",
                PersistedSubject.tableNameOf(requestedPlace.table),
                PersistedSubject.entityNameOf(stagedObject, knownPlace.mapping),
                { otherTableName: PersistedSubject.tableNameOf(knownPlace.table) }
            );
        }

        throw new UntrackedRowError(
            "tracked-elsewhere",
            PersistedSubject.tableNameOf(requestedPlace.table),
            PersistedSubject.entityNameOf(stagedObject, knownPlace.mapping)
        );
    }
}
