import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { UnitOfWorkUnavailableError } from "@voltis/modules/Database/Errors/UnitOfWorkUnavailableError";
import { getGlobalDatabaseManager } from "@voltis/modules/Database/Internal/GlobalDatabaseManagerAccessor";
import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";
import { TableConnection } from "@voltis/modules/Database/Orm/Internal/TableConnection";
import type { CommitOptions } from "@voltis/modules/Database/Orm/Types/CommitOptions";
import type { PersistenceBinding } from "@voltis/modules/Database/Orm/Types/PersistenceBinding";
import type { RepositoryReadOperation } from "@voltis/modules/Database/Orm/Types/RepositoryReadOperation";
import type { TrackedObjectEntry } from "@voltis/modules/Database/Orm/Types/TrackedObjectEntry";
import type { TransactionalOptions } from "@voltis/modules/Database/Orm/Types/TransactionalOptions";
import { CommitApplier } from "@voltis/modules/Database/Orm/UnitOfWork/CommitApplier";
import { CommitExecutor } from "@voltis/modules/Database/Orm/UnitOfWork/CommitExecutor";
import { CommitPlanner } from "@voltis/modules/Database/Orm/UnitOfWork/CommitPlanner";
import { DomainEventReleaser } from "@voltis/modules/Database/Orm/UnitOfWork/DomainEventReleaser";
import { EntityMethodGuard } from "@voltis/modules/Database/Orm/UnitOfWork/EntityMethodGuard";
import { PersistenceRegistry } from "@voltis/modules/Database/Orm/UnitOfWork/PersistenceRegistry";
import { ScopeEndReporter } from "@voltis/modules/Database/Orm/UnitOfWork/ScopeEndReporter";
import { TrackedRead } from "@voltis/modules/Database/Orm/UnitOfWork/TrackedRead";
import { TransactionHookQueue } from "@voltis/modules/Database/Orm/UnitOfWork/TransactionHookQueue";
import { UnitOfWorkState } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkState";
import type { UnitOfWorkSettings } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkSettings";
import { WriteOrder } from "@voltis/modules/Database/Orm/UnitOfWork/WriteOrder";
import type { TableDefinition } from "@voltis/modules/Database/Schema/TableDefinition";
import type { DatabaseTransaction } from "@voltis/modules/Database/Transactions/DatabaseTransaction";
import { TransactionScope } from "@voltis/modules/Database/Transactions/TransactionScope";
import type { TransactionSession } from "@voltis/modules/Database/Transactions/TransactionSession";
import type { TransactionHook } from "@voltis/modules/Database/Types/TransactionHook";
import type { UnitOfWorkOperation } from "@voltis/modules/Database/Types/UnitOfWorkOperation";
import { Clock } from "@voltis/modules/DateTime/Clock";
import { log } from "@voltis/modules/Logging/Helpers/log";

/**
 * Where a unit-of-work call runs: inside a live request scope, with its
 * state; after the scope it belongs to has ended; or outside any scope.
 */
type UnitOfWorkScope =
    | { readonly status: "live"; readonly state: UnitOfWorkState }
    | { readonly status: "ended" }
    | { readonly status: "frameless" };

/**
 * The unit-of-work engine: one instance for the process, behind the
 * Database module's slot. Each request scope's unit of work — its
 * identity map, staged writes and waiting callbacks — is a
 * `UnitOfWorkState` in that scope's instance store, created on first
 * use; the engine finds the calling code's scope and serves the call
 * from that state, so no request can reach another's.
 *
 * What the engine holds across requests is the persistence registry:
 * a map weakly keyed by object, from each object a request's unit of
 * work has tracked to its record — the state that owns it, its key as
 * loaded and its snapshot. Being process-wide is what lets it recognise
 * an object another unit of work of the same request tracks — a
 * command called in-process, or its caller — and a request's tracked
 * object given to `load()` from work the request runs outside its
 * frame, where no unit of work is active: it refuses either rather than
 * write it through the wrong unit of work or attach rows to it.
 * Another request's object is refused before that, by the ownership
 * gate every verb that takes an object starts with. Being weakly keyed,
 * a record goes with its object. The objects themselves are each
 * request's own: a state hands out proxies that refuse a read or a
 * write from any other request's scope, or after their own has ended,
 * so what one request put in a singleton yields nothing to another.
 *
 * A transaction owns what the work inside it stages for its connection
 * and the callbacks the work queues: a rollback drops what no commit
 * took, and its COMMIT drops and reports the rest, so a later commit
 * never writes it outside the transaction it belongs to. A `commit()`
 * inside a read-write transaction writes that work into it. In a
 * read-only one the server refuses writes to the application's
 * tables, so a commit inside it with writes for its connection is
 * refused before any SQL, while one with nothing to write is not.
 * Work a transaction started and did not await, still running once
 * the transaction has begun to settle, may not change the unit of work
 * through it: a staging, `unstage()` or `discard()` of a write on its
 * connection, an `afterCommit()` or a callback-dropping `discard()`
 * while it is the innermost transaction the calling code runs in, and
 * a `commit()` that would write through its connection, or that
 * writes nothing but would hand on callbacks while it is the
 * innermost, are refused with `TransactionSettledError`. `clear()`,
 * which writes nothing and drops no staged write, is not.
 *
 * A commit hands events on once its writes stand, behind its
 * callbacks: the domain events of the aggregate roots it wrote, then the
 * events declared on the `commit()` call; a `transactional()` call's
 * declared events follow the hooks its work queued. `DomainEventReleaser`
 * turns them into hooks, and a rollback that undoes a commit puts its
 * roots' events back.
 *
 * Outside any request scope (a module's `boot()`, the `serve` process,
 * a command declaring `runsInRequestScope = false`), there is no state
 * to track reads with, staging and `afterCommit()` are refused, and
 * `commit()`, `discard()` and `clear()` do nothing, since nothing can
 * have been staged, apart from `commit()` handing on the events declared
 * on it: to the transaction around the call, or at once outside any
 * transaction. After the scope a call belongs to has ended, the
 * commit methods, the staging verbs, tracked reads (upserts included),
 * `versionOf()` and `expectVersion()` are refused (`scope-ended`),
 * while `claim()` and `claimNewRow()` hand an object back unchanged, so
 * `make()` returns a plain row, and an entity built then is plain.
 */
export class UnitOfWorkEngine
{
    public static readonly displayName: string = "UnitOfWorkEngine";

    private readonly registry: PersistenceRegistry = new PersistenceRegistry();
    private readonly settings: UnitOfWorkSettings;
    private readonly scopeEndReporter: ScopeEndReporter;
    private readonly commitPlanner: CommitPlanner;
    private readonly commitExecutor: CommitExecutor;
    private readonly releaser: DomainEventReleaser;

    /**
     * `container` resolves the calling request's database state, which
     * says whether a `beginTransaction()` handle is open beside a commit
     * or upsert. `releaser` turns what a commit hands on as events into
     * after-commit hooks.
     */
    public constructor(settings: UnitOfWorkSettings, container: ServiceContainer, releaser: DomainEventReleaser)
    {
        this.settings = settings;
        this.releaser = releaser;
        this.scopeEndReporter = new ScopeEndReporter(settings);
        this.commitPlanner = new CommitPlanner(new WriteOrder());
        this.commitExecutor = new CommitExecutor(
            new CommitApplier(this.registry),
            settings.afterCommitHookFailureMode,
            container,
            releaser,
            this.registry
        );
    }

    /**
     * Begins a tracked read — a repository read, or an upsert — before it
     * sends any SQL: the calling code's scope is resolved once, here, so
     * a read that starts after its scope has ended is refused at once
     * (`scope-ended`), and a late upsert writes nothing. Outside any
     * scope the read tracks nothing. What the read loads is tracked
     * through the `TrackedRead` handed back, which refuses once the scope
     * ends, so one whose scope ends while a statement runs is refused
     * when its rows are back; an upsert's write stands by then.
     */
    public beginRead(operation: RepositoryReadOperation): TrackedRead
    {
        const scope = this.resolveScope();

        switch (scope.status)
        {
            case "live":
                return new TrackedRead(operation, scope.state);
            case "ended":
                throw new UnitOfWorkUnavailableError("scope-ended", operation);
            case "frameless":
                return new TrackedRead(operation, null);
        }
    }

    /** Refuses writes beside an open manual handle anywhere in the live request frames. */
    public async requireNoOpenManualTransaction(connectionName: string): Promise<void>
    {
        await this.commitExecutor.requireNoOpenManualTransaction(connectionName);
    }

    /**
     * Hands `object` to the calling code's request: inside a live scope,
     * the object comes back as that request's own — usable only there,
     * refusing a read or a write from another request, or after its
     * own has ended — which is how every row and entity the ORM hands
     * out is held. Outside any scope, or once the scope has ended, the
     * object comes back unchanged. `entityName` is the class name a
     * refusal names, or `null` for a row.
     */
    public claim<ObjectType extends object>(object: ObjectType, entityName: string | null): ObjectType
    {
        const scope = this.resolveScope();

        return scope.status === "live" ? scope.state.own(object, entityName) : object;
    }

    /**
     * Hands a new row `make()` built for `table` to the calling code's
     * request, as `claim()` hands a row, recording the table it belongs
     * to: staging it through a repository of another table, or through an
     * aggregate repository, and `persisted()` of it through a repository
     * of another table, are refused. Outside any scope, or once the scope
     * has ended, the row comes back unchanged, and plain.
     */
    public claimNewRow<RowType extends object>(row: RowType, table: TableDefinition): RowType
    {
        const scope = this.resolveScope();

        return scope.status === "live" ? scope.state.ownNewRow(row, table) : row;
    }

    /**
     * Hands an entity `Entity`'s constructor is making to the calling
     * code's request, as `claim()` does, once its class's methods and
     * accessors check the entity they run on (`EntityMethodGuard`), so a
     * member borrowed from its prototype cannot read another request's
     * entity either.
     */
    public claimEntity<EntityType extends object>(entity: EntityType): EntityType
    {
        EntityMethodGuard.guard(entity);

        return this.claim(entity, PersistedSubject.classNameOf(entity));
    }

    /**
     * Refuses, for a read that changes the rows of `table` it is handed
     * without staging them, another request's object, tracked or not,
     * one another unit of work owns, and one the unit of work places
     * elsewhere than as a row of `table`: `load()` sets their relation
     * properties, which would attach one request's rows to another
     * request's object, or read another table's row as one of `table`.
     * A plain object passes, since `load()` serves rows read with the
     * query builder; a value read off an object the ORM handed out does
     * not. Called before the read's first statement, so a refused read
     * sends nothing.
     */
    public requireOwnRowsOf(persistedObjects: readonly object[], table: TableDefinition, read: TrackedRead): void
    {
        const askingState = read.liveState();

        for (const persistedObject of persistedObjects)
        {
            UnitOfWorkState.requireUsableObject(persistedObject);

            const record = this.registry.recordFor(persistedObject);

            if (record !== null)
            {
                UnitOfWorkState.requireOwnedBy(persistedObject, record, askingState);
            }

            UnitOfWorkState.requireRowOf(persistedObject, record, table, askingState);
        }
    }

    /**
     * Refuses another request's object, or one whose request has ended,
     * with its own `RequestOwnedObjectError`, for a call that takes an
     * object but goes through none of the unit of work's other checks.
     */
    public requireUsableObject(persistedObject: object): void
    {
        UnitOfWorkState.requireUsableObject(persistedObject);
    }

    /**
     * Refuses, for `persisted()`, an object the unit of work places other
     * than as a row of `table`: one it holds a record of under another
     * table, or as an aggregate repository's entity; one the calling
     * code's scope has staged, or a commit of it deleted the row of,
     * there; and a row `make()` made for another table —
     * `UntrackedRowError`, `other-table` naming both tables, or
     * `tracked-elsewhere` — and a value read off an object the ORM handed
     * out (`value-of-another-object`). An object it places nowhere
     * passes.
     */
    public requireRowOf(persistedObject: object, table: TableDefinition): void
    {
        const scope = this.resolveScope();

        UnitOfWorkState.requireRowOf(
            persistedObject, 
            this.registry.recordFor(persistedObject), 
            table, 
            scope.status === "live" ? scope.state : null
        );
    }

    /**
     * Whether the unit of work holds a record of the object: loaded, or
     * stored by a commit, in any request.
     */
    public isTracked(persistedObject: object): boolean
    {
        return this.registry.recordFor(persistedObject) !== null;
    }

    /**
     * Whether a commit of the calling code's live scope deleted the
     * object's row, which no commit of it has inserted again since; never
     * outside a live scope.
     */
    public wasDeletedByCommit(persistedObject: object): boolean
    {
        const scope = this.resolveScope();

        return scope.status === "live" && scope.state.wasDeletedByCommit(persistedObject);
    }

    /**
     * The entry the calling request's unit of work holds for a tracked
     * object, for a call that reads what it recorded, such as its
     * version: refused outside a live scope, and for an object the
     * request holds no record of, places — holds, has staged, deleted
     * the row of, or `make()` made — for another table or under another
     * repository of this one, or another request owns, and for a value
     * read off an object the ORM handed out.
     */
    public trackedEntryFor(trackedObject: object, binding: PersistenceBinding, operation: UnitOfWorkOperation): TrackedObjectEntry
    {
        return this.requireLiveState(operation).requireTrackedEntry(trackedObject, binding);
    }

    public stage(stagedObject: object, binding: PersistenceBinding): void
    {
        this.requireLiveState("stage()").stage(stagedObject, binding);
    }

    public remove(stagedObject: object, binding: PersistenceBinding): void
    {
        this.requireLiveState("remove()").remove(stagedObject, binding);
    }

    public hardDelete(stagedObject: object, binding: PersistenceBinding): void
    {
        this.requireLiveState("hardDelete()").hardDelete(stagedObject, binding);
    }

    public restore(stagedObject: object, binding: PersistenceBinding): void
    {
        this.requireLiveState("restore()").restore(stagedObject, binding);
    }

    public unstage(stagedObject: object): void
    {
        this.requireLiveState("unstage()").unstage(stagedObject);
    }

    /**
     * Queues a callback for a successful commit planned after this call.
     * Queued inside a transaction, it is withdrawn if a rollback undoes the work
     * that queued it before a commit takes it, and dropped and reported
     * at the transaction's COMMIT if no commit inside took it. From work
     * a rolled-back savepoint scope left running it is refused like that
     * work's statements, and from work a transaction left running once it
     * began to settle with `TransactionSettledError` — in either case
     * when that transaction is the innermost one the calling code runs
     * in, since the callback would belong to it.
     */
    public afterCommit(callback: TransactionHook): void
    {
        this.requireLiveState("afterCommit()").queueAfterCommit(callback, TransactionScope.innermostSession());
    }

    /**
     * Writes what is staged: planned, every refusal made before any SQL,
     * then executed in its transaction shape and applied to memory once
     * the writes stand. The callbacks waiting for a commit run after it
     * stands, or join the COMMIT of the transaction around it, and so,
     * behind them, do the domain events of the aggregate roots it wrote
     * and the events `options.events` declares. A declared array holding
     * anything but an application event is refused before any SQL.
     * Outside any request scope nothing is written, and the declared
     * events wait for the COMMIT of the transaction around the call, or,
     * outside any transaction, are dispatched at once, every one checked
     * before any is delivered.
     *
     * Planning, writes and memory application take turns with the other
     * commits of the transaction the calling code runs in, or, outside
     * any, with the other commits outside one, and never wait for a
     * commit of another transaction, whose entries this one leaves to
     * it; callbacks run after that turn ends, still awaited here, so they
     * may commit again.
     * Refused, once planned, from work a transaction started and did not
     * await, once that transaction has begun to settle, when the commit would
     * write through its connection or, writing nothing, hand on
     * callbacks or events while it is the innermost transaction the
     * calling code runs in (`TransactionSettledError`).
     */
    public async commit(options?: CommitOptions): Promise<void>
    {
        const scope = this.resolveScope();
        const declaredEvents = options?.events;

        if (scope.status === "frameless")
        {
            await this.handOnOutsideAnyScope(declaredEvents);

            return;
        }

        this.releaser.requireDeclarable(declaredEvents);

        if (scope.status === "ended")
        {
            throw new UnitOfWorkUnavailableError("scope-ended", "commit()");
        }

        const state = scope.state;

        const completion = await state.commitInTurn(TransactionScope.innermostSession(), async () =>
        {
            // The scope may have ended while this commit waited for its
            // turn, emptying its unit of work: refused before any SQL.
            if (state.isEnded)
            {
                throw new UnitOfWorkUnavailableError("scope-ended", "commit()");
            }

            // Writes and eligible callbacks are captured in this synchronous
            // turn, and the writes held for this commit; anything queued
            // later waits for another commit. Every time it stamps is this
            // one reading of the framework clock.
            const plan = this.commitPlanner.plan(state.entriesAvailableToCommit(), state, TableConnection.nameOf, Clock.now());
            const events = this.releaser.capture(plan, declaredEvents);

            state.requireCommitOutsideSettledTransaction(plan, DomainEventReleaser.handsOnEvents(events));

            const callbacks = state.captureAfterCommitCallbacks();

            return await state.whileCommitting(plan.committedEntries, callbacks, async () => await this.commitExecutor.run(plan, state, callbacks, events));
        });

        await this.commitExecutor.runAfterCommit(completion);
    }

    /**
     * Runs `work` in a transaction on the given connection, or the
     * default one. The commits inside a read-write one flush into it:
     * their writes stand or fall with it at its COMMIT, when `work`
     * returns. In one opened with `readOnly: true` the server refuses
     * writes to the application's tables, so a commit inside it with
     * writes for its connection is refused before any SQL. The
     * `connection`, `afterCommit` and `events` options are taken out before
     * the transaction opens, so a nested `transactional()` compares only
     * real transaction options with the one it joins. The `afterCommit`
     * option is queued when `work` returns, with its result, after every
     * callback queued inside it, and runs once, after the outermost
     * COMMIT; the `events` option's events — an array, or a function
     * called with the result when `work` returns — are queued behind it,
     * one hook each. A declared array holding anything but an application
     * event is refused before the transaction opens, and one a function
     * returns before the transaction commits, rolling it back. If the
     * outermost transaction rolls back — an attempt before a retry
     * included, never a nested call, whose failure rolls back only its
     * savepoint — the objects first loaded through it leave the identity
     * map, so the next attempt reads them afresh, while one not first
     * loaded through it — held before, or loaded meanwhile by other work
     * of the request outside it — keeps the edits `work` made to it.
     *
     * A call whose request scope ends while it runs — one nothing
     * awaited — is refused with `UnitOfWorkUnavailableError`
     * (`scope-ended`) and a warning: when `work` would start in the ended
     * scope, a BEGIN or a retry having outlasted it, or returns into it,
     * its transaction, or a nested call's savepoint, rolls back, the
     * option's callback and events never queued; when the scope ends
     * while its COMMIT is in flight, its writes stand, and the unit of
     * work's hooks queued in it are dropped, with the warning
     * `TransactionHookQueue` gives; a nested call whose savepoint is
     * released into the ended scope leaves its writes to the transaction
     * around it. A failure of the transaction's own, a lost COMMIT or a
     * failing hook under the `throw` mode, is not replaced.
     */
    public async transactional<ResultType>(
        work: () => Promise<ResultType>,
        options?: TransactionalOptions<ResultType>
    ): Promise<ResultType>
    {
        if (this.resolveScope().status === "ended")
        {
            throw new UnitOfWorkUnavailableError("scope-ended", "transactional()");
        }

        const {
            connection: connectionName,
            afterCommit: afterCommitCallback,
            events: declaredEvents,
            ...transactionOptions
        } = options ?? {};

        if (declaredEvents !== undefined && typeof declaredEvents !== "function")
        {
            this.releaser.requireDeclarable(declaredEvents);
        }

        const enclosingSessions = new Set(TransactionScope.currentMap().values());
        const openedQueues: TransactionHookQueue[] = [];

        const result = await getGlobalDatabaseManager().connection(connectionName).transaction(async (transaction) =>
        {
            const session = UnitOfWorkEngine.sessionOf(transaction);
            const opensTransaction = enclosingSessions.has(session) === false;

            if (opensTransaction)
            {
                openedQueues.push(TransactionHookQueue.of(session));
            }

            this.refuseWorkInEndedScope(transaction.connectionName, opensTransaction);

            const workResult = await work();

            this.refuseWorkInEndedScope(transaction.connectionName, opensTransaction);

            const ownHooks: TransactionHook[] = [];

            if (afterCommitCallback !== undefined)
            {
                ownHooks.push(async () =>
                {
                    await afterCommitCallback(workResult);
                });
            }

            if (declaredEvents !== undefined)
            {
                const events = typeof declaredEvents === "function" ? [...declaredEvents(workResult)] : declaredEvents;

                this.releaser.requireDeclarable(events);
                ownHooks.push(...this.releaser.declaredEventHooks(events));
            }

            TransactionHookQueue.of(session).queue(ownHooks);

            return workResult;
        }, transactionOptions);

        if (this.resolveScope().status === "ended")
        {
            // The last attempt's queue: each retried attempt opens a
            // transaction of its own, and only the last can have committed.
            UnitOfWorkEngine.refuseSettlingIntoEndedScope(openedQueues.at(-1) ?? null, connectionName);
        }

        return result;
    }

    /** Drops the staged writes and the waiting callbacks. */
    public discard(): void
    {
        const scope = this.resolveScope();

        if (scope.status === "frameless")
        {
            return;
        }

        if (scope.status === "ended")
        {
            throw new UnitOfWorkUnavailableError("scope-ended", "discard()");
        }

        scope.state.discard();
    }

    /**
     * Drops the identity map, while each object keeps its record;
     * refused while writes are staged.
     */
    public clear(): void
    {
        const scope = this.resolveScope();

        if (scope.status === "frameless")
        {
            return;
        }

        if (scope.status === "ended")
        {
            throw new UnitOfWorkUnavailableError("scope-ended", "clear()");
        }

        scope.state.clear();
    }

    private requireLiveState(operation: UnitOfWorkOperation): UnitOfWorkState
    {
        const scope = this.resolveScope();

        switch (scope.status)
        {
            case "live":
                return scope.state;
            case "ended":
                throw new UnitOfWorkUnavailableError("scope-ended", operation);
            case "frameless":
                throw new UnitOfWorkUnavailableError("no-scope", operation);
        }
    }

    /**
     * What a commit outside any request scope hands on: only the events
     * declared on it, since it writes nothing. Inside a transaction they
     * wait for its COMMIT, as those of a commit with nothing to write do
     * inside a request, so a rollback drops them with the work, and they
     * are refused from work the transaction left running once it began to
     * settle. Outside any transaction there is nothing to wait for, and
     * they are dispatched at once.
     */
    private async handOnOutsideAnyScope(declaredEvents: CommitOptions["events"]): Promise<void>
    {
        const surroundingSession = TransactionScope.innermostSession();

        if (declaredEvents === undefined || surroundingSession === null)
        {
            await this.releaser.dispatchOutsideAnyScope(declaredEvents);

            return;
        }

        this.releaser.requireDeclarable(declaredEvents);
        UnitOfWorkState.requireUnsettledTransaction(surroundingSession);
        TransactionHookQueue.of(surroundingSession).queue(this.releaser.declaredEventHooksFor(declaredEvents));
    }

    /**
     * Refuses, from inside the transaction, work that would start in or
     * return into an ended request scope, which rolls the transaction, or
     * a nested call's savepoint, back.
     */
    private refuseWorkInEndedScope(connectionName: string, opensTransaction: boolean): void
    {
        if (this.resolveScope().status !== "ended")
        {
            return;
        }

        UnitOfWorkEngine.refuseTransactionalOutlivingItsScope(
            connectionName,
            opensTransaction ? "rolled back" : "savepoint rolled back",
            opensTransaction
                ? "Its transaction was rolled back, and nothing queued in it runs."
                : "Its savepoint was rolled back, and nothing queued in it runs."
        );
    }

    /**
     * Refuses a `transactional()` call whose transaction settled after
     * its request scope ended. One that opened the transaction is refused
     * only when its COMMIT found the scope ended, which dropped its hooks
     * with a warning of their own; one whose scope ended while its hooks
     * ran leaves them to fail as a commit's do once its writes have
     * stood. A nested call's savepoint was released, so its writes stand
     * or fall with the transaction around it.
     */
    private static refuseSettlingIntoEndedScope(openedQueue: TransactionHookQueue | null, connectionName: string | undefined): void
    {
        if (openedQueue === null)
        {
            UnitOfWorkEngine.refuseTransactionalOutlivingItsScope(
                connectionName ?? getGlobalDatabaseManager().defaultConnectionName(),
                "savepoint released",
                "Its savepoint was released, so its writes stand or fall with the transaction around it."
            );
        }

        if (openedQueue.wasDroppedAtCommit)
        {
            throw new UnitOfWorkUnavailableError("scope-ended", "transactional()");
        }
    }

    /**
     * Warns of a `transactional()` call that was still running when its
     * request scope ended — `outcome` says what became of its work — and
     * refuses it, as any unit-of-work call after its scope has ended is.
     */
    private static refuseTransactionalOutlivingItsScope(
        connectionName: string,
        transactionOutcome: "rolled back" | "savepoint rolled back" | "savepoint released",
        outcome: string
    ): never
    {
        log().channel("Database").warn(
            `transactional() on '${connectionName}' was still running when its request scope ended. ${outcome} ` +
            `Await transactional() before the handler or command returns.`,
            { connection: connectionName, transactionOutcome: transactionOutcome }
        );

        throw new UnitOfWorkUnavailableError("scope-ended", "transactional()");
    }

    /** The session `transaction` runs on, which its own callback always runs inside. */
    private static sessionOf(transaction: DatabaseTransaction): TransactionSession
    {
        const session = TransactionScope.activeSessionFor(transaction.connectionName);

        if (session === null)
        {
            throw new Error(`transactional() found no transaction open on '${transaction.connectionName}' inside its own callback.`);
        }

        return session;
    }

    /**
     * The calling code's scope. A frame whose store is disposed belongs
     * to a request that has ended — work that outlived it — which is a
     * different thing from running outside any request.
     */
    private resolveScope(): UnitOfWorkScope
    {
        const frame = RequestScope.currentFrame();

        if (frame === null)
        {
            return { status: "frameless" };
        }

        const store = frame.requestScopedInstanceStore;

        if (store.isDisposed)
        {
            return { status: "ended" };
        }

        return {
            status: "live",
            state: UnitOfWorkState.forStore(store, UnitOfWorkState.requestStoreOf(frame), this.registry, this.scopeEndReporter, this.settings),
        };
    }
}
