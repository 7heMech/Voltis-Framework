import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import { ColumnDecryptionError } from "@voltis/modules/Database/Errors/ColumnDecryptionError";
import { CommitInReadOnlyTransactionError } from "@voltis/modules/Database/Errors/CommitInReadOnlyTransactionError";
import { CommitIntegrityError } from "@voltis/modules/Database/Errors/CommitIntegrityError";
import { CommitSpansConnectionsError } from "@voltis/modules/Database/Errors/CommitSpansConnectionsError";
import { ConnectionLostError } from "@voltis/modules/Database/Errors/ConnectionLostError";
import { ManualTransactionOpenError } from "@voltis/modules/Database/Errors/ManualTransactionOpenError";
import { StaleEntityError } from "@voltis/modules/Database/Errors/StaleEntityError";
import { UniqueViolationError } from "@voltis/modules/Database/Errors/UniqueViolationError";
import { UnitOfWorkUnavailableError } from "@voltis/modules/Database/Errors/UnitOfWorkUnavailableError";
import { UnrepresentableNumericValueError } from "@voltis/modules/Database/Errors/UnrepresentableNumericValueError";
import { UnrepresentableTemporalValueError } from "@voltis/modules/Database/Errors/UnrepresentableTemporalValueError";
import { DatabaseRequestState } from "@voltis/modules/Database/Internal/DatabaseRequestState";
import { getGlobalDatabaseManager } from "@voltis/modules/Database/Internal/GlobalDatabaseManagerAccessor";
import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";
import type { CommitCallbacks } from "@voltis/modules/Database/Orm/Types/CommitCallbacks";
import type { CommitEventCapture } from "@voltis/modules/Database/Orm/Types/CommitEventCapture";
import type { CommitPlan } from "@voltis/modules/Database/Orm/Types/CommitPlan";
import type { ExecutedWrite } from "@voltis/modules/Database/Orm/Types/ExecutedWrite";
import type { PartRowSelection } from "@voltis/modules/Database/Orm/Types/PartRowSelection";
import type { PersistenceBinding } from "@voltis/modules/Database/Orm/Types/PersistenceBinding";
import type { PlannedWrite } from "@voltis/modules/Database/Orm/Types/PlannedWrite";
import type { QueuedAfterCommitCallback } from "@voltis/modules/Database/Orm/Types/QueuedAfterCommitCallback";
import type { RecordedKey } from "@voltis/modules/Database/Orm/Types/RecordedKey";
import type { WriteShape } from "@voltis/modules/Database/Orm/Types/WriteShape";
import type { CommitApplier } from "@voltis/modules/Database/Orm/UnitOfWork/CommitApplier";
import type { DomainEventReleaser } from "@voltis/modules/Database/Orm/UnitOfWork/DomainEventReleaser";
import type { PersistenceRegistry } from "@voltis/modules/Database/Orm/UnitOfWork/PersistenceRegistry";
import { RollbackJournal } from "@voltis/modules/Database/Orm/UnitOfWork/RollbackJournal";
import { TransactionEndReporter } from "@voltis/modules/Database/Orm/UnitOfWork/TransactionEndReporter";
import { TransactionHookQueue } from "@voltis/modules/Database/Orm/UnitOfWork/TransactionHookQueue";
import type { UnitOfWorkState } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkState";
import type { ReturningQuery } from "@voltis/modules/Database/Query/Builders/ReturningQuery";
import type { BooleanExpression, Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import type { NumericExpression } from "@voltis/modules/Database/Query/Expressions/NumericExpression";
import type { SingleColumnQuery } from "@voltis/modules/Database/Query/Expressions/Types/SingleColumnQuery";
import { and } from "@voltis/modules/Database/Query/Helpers/and";
import { PostgresDialect } from "@voltis/modules/Database/Sql/PostgresDialect";
import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { AfterCommitHookRunner } from "@voltis/modules/Database/Transactions/AfterCommitHookRunner";
import { TransactionScope } from "@voltis/modules/Database/Transactions/TransactionScope";
import type { TransactionSession } from "@voltis/modules/Database/Transactions/TransactionSession";
import type { AfterCommitHookFailureMode } from "@voltis/modules/Database/Types/AfterCommitHookFailureMode";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
import { log } from "@voltis/modules/Logging/Helpers/log";

type WritesCommitPlan = Extract<CommitPlan, { readonly outcome: "writes" }>;
type NothingToWritePlan = Extract<CommitPlan, { readonly outcome: "nothing-to-write" }>;

type PlannedInsert = Extract<PlannedWrite, { readonly operation: "insert" }>;
type PlannedUpdate = Extract<PlannedWrite, { readonly operation: "update" }>;
type PlannedDelete = Extract<PlannedWrite, { readonly operation: "delete" }>;
type PlannedPartsDelete = Extract<PlannedWrite, { readonly operation: "delete-parts" }>;

/** An INSERT of an object holding its whole key. */
type KeyedInsert = PlannedInsert & { readonly heldKey: RecordedKey };

/** INSERTs sharing one binding, in staging order: never none. */
type BindingInserts = readonly [PlannedInsert, ...PlannedInsert[]];

type ExecutedInsert = Extract<ExecutedWrite, { readonly operation: "insert" }>;

/** The keys an attempt's INSERTs have returned so far, by the object each inserted. */
type InsertedKeys = ReadonlyMap<object, RecordedKey>;

/**
 * An INSERT's query: built before the first statement is sent, or — for
 * parts whose owners are new, with keys the database generates — built
 * when its turn comes, once those owners' INSERTs have returned the keys
 * its via cells take.
 */
type InsertQuery =
    | { readonly state: "built"; readonly query: ReturningQuery<DatabaseRow> }
    | { readonly state: "waiting-for-owner-keys"; readonly build: (insertedKeys: InsertedKeys) => ReturningQuery<DatabaseRow> };

/**
 * A statement the commit runs: built before the first is sent, save an
 * INSERT waiting for its owners' keys, and run again on each attempt
 * the transaction retries.
 */
type CommitStatement =
    | {
        readonly kind: "insert-keyed-rows";
        readonly binding: PersistenceBinding;
        readonly writes: readonly [KeyedInsert, ...KeyedInsert[]];
        readonly query: InsertQuery;
    }
    | {
        readonly kind: "insert-one-row";
        readonly write: PlannedInsert;
        readonly query: InsertQuery;
    }
    | {
        readonly kind: "update";
        readonly write: PlannedUpdate;
        readonly execute: () => Promise<number>;
    }
    | {
        readonly kind: "delete-rows";
        readonly binding: PersistenceBinding;
        readonly writes: readonly PlannedDelete[];
        readonly execute: () => Promise<number>;
    }
    | {
        readonly kind: "delete-part-rows";
        readonly write: PlannedPartsDelete;
        readonly execute: () => Promise<number>;
    };

/**
 * Runs a commit's plan: builds every statement before sending the
 * first, so the query builder's own refusals fire before any SQL, sends
 * them in the transaction shape the situation calls for, checks every
 * answer against the plan, applies the writes to memory once they
 * stand, and queues the callbacks for the surrounding transaction or
 * returns them to run once the commit's serial write turn has ended.
 * Each outcome takes only the callback entries captured with the plan
 * that are still queued; callbacks added during SQL wait for another commit.
 * Behind the callbacks come the hooks that release the domain events of
 * the aggregates the commit wrote, then those that deliver the events
 * declared on it (`DomainEventReleaser`). A commit whose outcome is
 * unknown drops its events with its callbacks; one that fails takes
 * neither, and its aggregates keep their events.
 *
 * A commit whose request scope ends while it runs — one nothing awaited
 * — applies nothing to the request's objects, which are no longer
 * usable, and drops its callbacks and events, which would run for a
 * request that is over. It is refused with `UnitOfWorkUnavailableError`
 * (`scope-ended`) and a warning counting what it sent and dropped:
 * before any SQL when the scope ended before its statements were sent,
 * and once they are back otherwise, when its writes stand or, in a
 * flush, stand or fall with the transaction. One whose connection was
 * lost, or whose lone statement's answer did not match, keeps its own
 * error. Inside a transaction, the hooks a commit hands on are queued
 * through `TransactionHookQueue`, which drops them when the transaction
 * commits after the request scope settling it has ended.
 *
 * The shapes:
 *
 * - Inside a read-write transaction on the writes' connection, the
 *   writes go in a flush: a savepoint scope that makes work from outside
 *   it wait rather than refusing it. A failed flush leaves the staged
 *   set intact and rolls back to its savepoint, so the transaction stays
 *   usable — unless the failure dooms it, as a lost connection, a
 *   deadlock or a serialisation failure does, and the transaction can
 *   only roll back. A flush never waits on work outside it — it runs
 *   only its own statements, `toRow()` ran when the commit was planned,
 *   the callbacks run after the transaction commits, and the wait for
 *   an earlier commit comes before the scope opens — so the work it
 *   makes wait can never be what it is waiting for. Keep it that way.
 * - One statement runs alone: a single statement is atomic.
 * - Two or more run in a transaction of their own, which the
 *   configured `database.transactions.defaultRetries` re-runs from the
 *   same statements. A multi-row INSERT is split into several once its
 *   rows number more than 65,535 divided by the columns its table
 *   declares, rounded down — 257 for 255 columns — whatever they bind,
 *   and a DELETE over a composite key once its rows number more than
 *   65,535 divided by the key's columns. Split, a statement that would
 *   have run alone takes this shape, and inside a transaction the
 *   statements go in its flush.
 *
 * Refused before any SQL, checked in this order: a commit inside a
 * transaction whose writes belong to a connection with no transaction
 * open on it (`CommitSpansConnectionsError`), a commit beside a
 * `beginTransaction()` handle open on the writes' connection in this
 * request (`ManualTransactionOpenError`), and a commit inside a
 * read-only transaction open on the writes' connection
 * (`CommitInReadOnlyTransactionError`). A commit with nothing to write
 * sends no SQL, and none of them applies to it.
 */
export class CommitExecutor
{
    public static readonly displayName: string = "CommitExecutor";

    private readonly applier: CommitApplier;
    private readonly afterCommitHookFailureMode: AfterCommitHookFailureMode;
    private readonly container: ServiceContainer;
    private readonly releaser: DomainEventReleaser;
    private readonly registry: PersistenceRegistry;

    /**
     * `registry` says which aggregate roots a commit tracks once it has
     * applied, so their events are released with it.
     */
    public constructor(
        applier: CommitApplier,
        afterCommitHookFailureMode: AfterCommitHookFailureMode,
        container: ServiceContainer,
        releaser: DomainEventReleaser,
        registry: PersistenceRegistry
    )
    {
        this.applier = applier;
        this.afterCommitHookFailureMode = afterCommitHookFailureMode;
        this.container = container;
        this.releaser = releaser;
        this.registry = registry;
    }

    public async run(
        plan: CommitPlan,
        state: UnitOfWorkState,
        callbacks: readonly QueuedAfterCommitCallback[],
        events: CommitEventCapture
    ): Promise<CommitCallbacks>
    {
        if (plan.outcome === "nothing-to-write")
        {
            return this.finishWithNothingToWrite(plan, state, callbacks, events);
        }

        const ambientSession = TransactionScope.activeSessionFor(plan.connectionName);

        if (ambientSession === null)
        {
            CommitExecutor.requireNoTransactionOnAnotherConnection(plan.connectionName);
        }

        await this.requireNoOpenManualTransaction(plan.connectionName);

        // The scope may have ended during that wait: refused before any SQL.
        if (state.isEnded)
        {
            this.refuseCommitOutlivingItsScope(plan, callbacks, events, "were never sent");
        }

        if (ambientSession !== null)
        {
            CommitExecutor.requireReadWriteTransaction(ambientSession);
        }

        const statements = CommitExecutor.prepareStatements(plan, getGlobalDatabaseManager().connection(plan.connectionName));

        if (ambientSession !== null)
        {
            await this.flushInTransaction(plan, statements, state, ambientSession, callbacks, events);

            return { callbacks: [], connectionName: plan.connectionName };
        }

        const [onlyStatement, ...laterStatements] = statements;

        if (onlyStatement !== undefined && laterStatements.length === 0)
        {
            return await this.runAlone(plan, onlyStatement, state, callbacks, events);
        }

        return await this.runInOwnTransaction(plan, statements, state, callbacks, events);
    }

    /** Awaited by commit() after its write turn ends, so callbacks may commit again. */
    public async runAfterCommit(completion: CommitCallbacks): Promise<void>
    {
        await AfterCommitHookRunner.run(completion.callbacks, this.afterCommitHookFailureMode, completion.connectionName);
    }

    /**
     * A commit with nothing to write takes its entries out of the staged
     * set and hands back its callbacks and the hooks that deliver its
     * events — or, inside a transaction, queues them for its COMMIT, the
     * events' undo recorded with that transaction.
     */
    private finishWithNothingToWrite(
        plan: NothingToWritePlan,
        state: UnitOfWorkState,
        capturedCallbacks: readonly QueuedAfterCommitCallback[],
        events: CommitEventCapture
    ): CommitCallbacks
    {
        state.stagedSet.clearCommitted(plan.committedEntries);

        const callbacks = state.takeAfterCommitCallbacks(capturedCallbacks);
        const surroundingSession = TransactionScope.innermostActiveSession();
        const journal = surroundingSession === null
            ? RollbackJournal.forStandingCommit(state)
            : RollbackJournal.forTransaction(surroundingSession, state);
        const hooks = [...callbacks, ...this.releaser.release(events, (root) => this.wasWrittenOrTracked(root, []), journal)];

        if (surroundingSession !== null)
        {
            TransactionHookQueue.of(surroundingSession).queue(hooks);

            return { callbacks: [], connectionName: surroundingSession.connectionName };
        }

        return { callbacks: hooks, connectionName: null };
    }

    private async flushInTransaction(
        plan: WritesCommitPlan,
        statements: readonly CommitStatement[],
        state: UnitOfWorkState,
        session: TransactionSession,
        callbacks: readonly QueuedAfterCommitCallback[],
        events: CommitEventCapture
    ): Promise<void>
    {
        const executedWrites = await session.runner.runFlushScope(
            session,
            async () => await CommitExecutor.runStatements(statements, true)
        );

        if (state.isEnded)
        {
            this.refuseCommitOutlivingItsScope(plan, callbacks, events, "were sent inside the transaction around it, and stand or fall with it");
        }

        // The flush released: its writes stand inside the transaction,
        // and this code runs again in the scope of whoever called
        // commit(), which owns the journal's undo, the callbacks and the
        // events.
        const journal = RollbackJournal.forTransaction(session, state);

        CommitExecutor.warnWhenRollbackUndoesOutsideWrites(plan, session, journal);
        this.applier.apply(plan, executedWrites, state, journal);

        TransactionHookQueue.of(session).queue([
            ...state.takeAfterCommitCallbacks(callbacks),
            ...this.releaser.release(events, (root) => this.wasWrittenOrTracked(root, executedWrites), journal),
        ]);
    }

    /**
     * A flush takes what the calling code may commit, writes staged
     * outside its transaction among them, and those are not staged again
     * if a rollback undoes the flush. A retried attempt's work stages
     * again only what it staged itself, so the retry would succeed
     * without writing them: the rollback warns. An object taken with
     * nothing to write loses nothing by it, and is left out.
     */
    private static warnWhenRollbackUndoesOutsideWrites(plan: WritesCommitPlan, session: TransactionSession, journal: RollbackJournal): void
    {
        const writtenObjects = new Set<object>([
            ...plan.writes.map((write) => write.stagedObject),
            ...plan.ownedPartsRefreshes.map((refresh) => refresh.entry.trackedObject),
        ]);
        const outsideWrites = plan.committedEntries.filter(
            (entry) => entry.transactionSession !== session && writtenObjects.has(entry.stagedObject)
        );

        if (outsideWrites.length === 0)
        {
            return;
        }

        journal.record(() =>
        {
            TransactionEndReporter.reportUndoneOutsideWrites(session.connectionName, outsideWrites);

            return undefined;
        });
    }

    private async runAlone(
        plan: WritesCommitPlan,
        statement: CommitStatement,
        state: UnitOfWorkState,
        callbacks: readonly QueuedAfterCommitCallback[],
        events: CommitEventCapture
    ): Promise<CommitCallbacks>
    {
        let executedWrites: readonly ExecutedWrite[];

        try
        {
            executedWrites = await CommitExecutor.runStatements([statement], false);
        }
        catch (statementFailure)
        {
            // A lone statement whose answer was lost with the connection
            // may or may not have run, and returned nothing to track.
            if (statementFailure instanceof ConnectionLostError)
            {
                this.abandonLostCommit(plan, [], state, callbacks, events);
            }

            // A lone statement whose answer did not match the plan — an
            // INSERT whose returned rows could not be decoded included —
            // has run, and its writes stand, or may, so they must not be
            // written again.
            if (statementFailure instanceof CommitIntegrityError && statementFailure.rolledBack === false)
            {
                this.abandonMismatchedCommit(plan, state, callbacks, events);
            }

            throw statementFailure;
        }

        return this.finishStandingCommit(plan, executedWrites, state, callbacks, events);
    }

    /**
     * A commit outside any transaction whose writes stand: applied, its
     * callbacks taken, and the hooks that deliver its events behind them,
     * all handed back to run once the commit's turn ends.
     */
    private finishStandingCommit(
        plan: WritesCommitPlan,
        executedWrites: readonly ExecutedWrite[],
        state: UnitOfWorkState,
        callbacks: readonly QueuedAfterCommitCallback[],
        events: CommitEventCapture
    ): CommitCallbacks
    {
        if (state.isEnded)
        {
            this.refuseCommitOutlivingItsScope(plan, callbacks, events, "were sent and stand");
        }

        const journal = RollbackJournal.forStandingCommit(state);

        this.applier.apply(plan, executedWrites, state, journal);

        const hooks = [
            ...state.takeAfterCommitCallbacks(callbacks),
            ...this.releaser.release(events, (root) => this.wasWrittenOrTracked(root, executedWrites), journal),
        ];

        return { callbacks: hooks, connectionName: plan.connectionName };
    }

    /**
     * Whether a commit wrote `root`, or tracks it once applied: a root it
     * did neither for — a new one it wrote nothing for — keeps its events.
     */
    private wasWrittenOrTracked(root: object, executedWrites: readonly ExecutedWrite[]): boolean
    {
        return this.registry.recordFor(root) !== null
            || executedWrites.some((executedWrite) => executedWrite.write.stagedObject === root);
    }

    /**
     * A commit whose lone statement ran but answered other than the plan
     * expected, or with rows that could not be decoded: its writes stand,
     * or may, so the commit's staged writes leave the staged set and its
     * callbacks and events are dropped, as a lost commit's are, and a
     * retried `commit()` writes nothing twice. Nothing is applied to the
     * objects, since the answer cannot be trusted to describe their rows.
     * `CommitIntegrityError`, which says so, propagates.
     */
    private abandonMismatchedCommit(
        plan: WritesCommitPlan,
        state: UnitOfWorkState,
        callbacks: readonly QueuedAfterCommitCallback[],
        events: CommitEventCapture
    ): void
    {
        state.stagedSet.clearCommitted(plan.committedEntries);
        state.takeAfterCommitCallbacks(callbacks);

        // An ended request's aggregates are no longer usable, and no
        // later commit of it can release their events.
        if (state.isEnded === false)
        {
            this.releaser.drop(events);
        }
    }

    private async runInOwnTransaction(
        plan: WritesCommitPlan,
        statements: readonly CommitStatement[],
        state: UnitOfWorkState,
        callbacks: readonly QueuedAfterCommitCallback[],
        events: CommitEventCapture
    ): Promise<CommitCallbacks>
    {
        const connection = getGlobalDatabaseManager().connection(plan.connectionName);

        // What the latest attempt reached: its session, and the writes its
        // statements ran once they had all run.
        let latestAttempt: {
            readonly session: TransactionSession | null;
            readonly executedWrites: readonly ExecutedWrite[] | null;
        } = { session: null, executedWrites: null };
        let executedWrites: readonly ExecutedWrite[];

        try
        {
            executedWrites = await connection.transaction(async () =>
            {
                const session = TransactionScope.activeSessionFor(plan.connectionName);

                latestAttempt = { session: session, executedWrites: null };

                const attemptWrites = await CommitExecutor.runStatements(statements, true);

                latestAttempt = { session: session, executedWrites: attemptWrites };

                return attemptWrites;
            });
        }
        catch (transactionFailure)
        {
            const attemptWrites = latestAttempt.executedWrites;

            // Every statement ran and the connection was lost: unless the
            // COMMIT is known never to have been sent, the writes may
            // stand.
            if (
                transactionFailure instanceof ConnectionLostError
                && attemptWrites !== null
                && latestAttempt.session?.wasTerminalStatementSent !== false
            )
            {
                this.abandonLostCommit(plan, attemptWrites, state, callbacks, events);
            }

            throw transactionFailure;
        }

        return this.finishStandingCommit(plan, executedWrites, state, callbacks, events);
    }

    /**
     * A commit whose answer was lost with the connection, so whether its
     * writes stand is unknown: rather than risk writing anything twice,
     * the unit of work treats the inserts whose rows came back as
     * stored, clears the commit's staged writes, and drops its
     * callbacks and its events — the domain events of every aggregate it
     * took and the events declared on it — which belong to a commit that
     * may not have happened. The error propagates.
     */
    private abandonLostCommit(
        plan: WritesCommitPlan,
        executedWrites: readonly ExecutedWrite[],
        state: UnitOfWorkState,
        callbacks: readonly QueuedAfterCommitCallback[],
        events: CommitEventCapture
    ): void
    {
        const scopeEnded = state.isEnded;

        // An ended request's objects are no longer usable, and its unit
        // of work has already let go of its staged writes and callbacks.
        const trackedInsertCount = scopeEnded ? 0 : this.applier.applyLostCommit(plan, executedWrites, state);
        const droppedCallbackCount = scopeEnded ? callbacks.length : state.takeAfterCommitCallbacks(callbacks).length;
        const droppedEventCount = scopeEnded ? this.releaser.countHandedOn(events) : this.releaser.drop(events);
        const trackingOutcome = scopeEnded
            ? "its request scope had ended, so nothing was applied to its objects"
            : `${trackedInsertCount} inserted object(s) are tracked as stored, so one that never landed fails with ` +
                `StaleEntityError on its next update`;

        log().channel("Database").warn(
            `commit() lost its connection on '${plan.connectionName}' after its writes were sent, so whether they ` +
            `stand is unknown. Its ${plan.committedEntries.length} staged write(s) are cleared, so a retried ` +
            `commit() writes nothing twice; ${trackingOutcome}; ${droppedCallbackCount} afterCommit ` +
            `callback(s) and ${droppedEventCount} event(s) were dropped.`,
            {
                connection: plan.connectionName,
                stagedWriteCount: plan.committedEntries.length,
                trackedInsertCount: trackedInsertCount,
                droppedCallbackCount: droppedCallbackCount,
                droppedEventCount: droppedEventCount,
            }
        );
    }

    /**
     * Refuses a commit whose request scope ended while it ran: the
     * request's objects are no longer usable, so nothing is applied to
     * them, and its callbacks and events, which would run for a request
     * that is over, are dropped. `writesOutcome` says what became of its
     * writes — never sent, or sent — for the warning that counts what was
     * dropped, since the request-end report leaves a running commit's
     * writes and callbacks to it.
     */
    private refuseCommitOutlivingItsScope(
        plan: WritesCommitPlan,
        callbacks: readonly QueuedAfterCommitCallback[],
        events: CommitEventCapture,
        writesOutcome: string
    ): never
    {
        const droppedEventCount = this.releaser.countHandedOn(events);

        log().channel("Database").warn(
            `commit() on '${plan.connectionName}' was still running when its request scope ended. Its ` +
            `${plan.committedEntries.length} staged write(s) ${writesOutcome}, but nothing was applied to ` +
            `the request's objects, and its ${callbacks.length} afterCommit callback(s) and ${droppedEventCount} ` +
            `event(s) were dropped. Await commit() before the handler or command returns.`,
            {
                connection: plan.connectionName,
                stagedWriteCount: plan.committedEntries.length,
                droppedCallbackCount: callbacks.length,
                droppedEventCount: droppedEventCount,
            }
        );

        throw new UnitOfWorkUnavailableError("scope-ended", "commit()");
    }

    /**
     * Runs the statements in order, checks every answer against the
     * plan, and returns each write they ran with what it got back. A
     * unique violation becomes what the written object's repository
     * translates it to. `insideTransaction` says whether a failure rolls
     * the writes back, which `CommitIntegrityError` reports; when it does
     * not, an INSERT whose returned rows cannot be decoded fails with
     * `CommitIntegrityError` too.
     */
    private static async runStatements(
        statements: readonly CommitStatement[],
        insideTransaction: boolean
    ): Promise<readonly ExecutedWrite[]>
    {
        const executedWrites: ExecutedWrite[] = [];
        const insertedKeys = new Map<object, RecordedKey>();

        for (const statement of statements)
        {
            switch (statement.kind)
            {
                case "insert-keyed-rows":
                {
                    // Rows batch only into a table without duplicate
                    // translations, so a batch's violation is translated
                    // only when it is a primary-key collision, which names
                    // the table and the class, never one row.
                    const [firstWrite] = statement.writes;
                    const returnedRows = await CommitExecutor.readingReturnedRows(
                        async () => await CommitExecutor.translatingDuplicates(
                            async () => await CommitExecutor.queryOf(statement.query, insertedKeys).get(),
                            statement.binding,
                            firstWrite.stagedObject,
                            "insert"
                        ),
                        statement.binding,
                        insideTransaction
                    );

                    CommitExecutor.recordInsertedKeys(
                        CommitExecutor.matchRowsByKey(statement, returnedRows, insideTransaction),
                        insertedKeys,
                        executedWrites
                    );
                    break;
                }
                case "insert-one-row":
                {
                    const returnedRows = await CommitExecutor.readingReturnedRows(
                        async () => await CommitExecutor.translatingDuplicates(
                            async () => await CommitExecutor.queryOf(statement.query, insertedKeys).get(),
                            statement.write.binding,
                            statement.write.stagedObject,
                            "insert"
                        ),
                        statement.write.binding,
                        insideTransaction
                    );

                    CommitExecutor.recordInsertedKeys(
                        [CommitExecutor.requireOneStoredRow(statement.write, returnedRows, insideTransaction)],
                        insertedKeys,
                        executedWrites
                    );
                    break;
                }
                case "update":
                {
                    const affectedRowCount = await CommitExecutor.translatingDuplicates(
                        statement.execute,
                        statement.write.binding,
                        statement.write.stagedObject,
                        "update"
                    );

                    // A retirement retires only a live row, so no row means the
                    // row was retired or deleted since the load: nothing to do.
                    if (statement.write.isRetirement && affectedRowCount === 0)
                    {
                        executedWrites.push({ operation: "update", write: statement.write, updatedRow: false });
                        break;
                    }

                    CommitExecutor.requireOneUpdatedRow(statement.write, affectedRowCount, insideTransaction);
                    executedWrites.push({ operation: "update", write: statement.write, updatedRow: true });
                    break;
                }
                case "delete-rows":
                    CommitExecutor.requireNoExtraDeletedRows(statement, await statement.execute(), insideTransaction);
                    executedWrites.push(...statement.writes.map((write): ExecutedWrite => ({ operation: "delete", write: write })));
                    break;
                case "delete-part-rows":
                    // Any number of rows may go: every part row of the
                    // removed owners, those added since they were loaded
                    // included, and none when there were none.
                    await statement.execute();
                    executedWrites.push({ operation: "delete-parts", write: statement.write });
                    break;
            }
        }

        return executedWrites;
    }

    /**
     * Runs a write, turning a unique violation into what the written
     * object's repository translates it to: the application's own error,
     * an `UntrackedRowError` for a new object's primary-key collision, or
     * the violation itself.
     */
    private static async translatingDuplicates<ResultType>(
        write: () => Promise<ResultType>,
        binding: PersistenceBinding,
        writtenObject: object,
        operation: "insert" | "update"
    ): Promise<ResultType>
    {
        try
        {
            return await write();
        }
        catch (writeFailure)
        {
            if (writeFailure instanceof UniqueViolationError)
            {
                throw binding.duplicates.translate(writeFailure, writtenObject, operation);
            }

            throw writeFailure;
        }
    }

    /**
     * Runs an INSERT and hands back the rows it returned. An INSERT run
     * on its own whose returned rows cannot be decoded has run, since the
     * server answered before the rows were read, and its rows stand, or
     * may: a cell the driver's type parser refuses hides any error the
     * server sends after the rows, such as a deferred constraint failing
     * at the statement's own COMMIT. Either way the INSERT must not be
     * sent again, so the failure is an answer that does not match the
     * plan — `CommitIntegrityError` with `rolledBack: false` and the
     * decode failure as its cause — and the commit clears its staged
     * writes. Inside a transaction, whose rollback undoes the INSERT, the
     * decode failure propagates as itself.
     */
    private static async readingReturnedRows(
        insert: () => Promise<readonly DatabaseRow[]>,
        binding: PersistenceBinding,
        insideTransaction: boolean
    ): Promise<readonly DatabaseRow[]>
    {
        try
        {
            return await insert();
        }
        catch (insertFailure)
        {
            if (insideTransaction === false && CommitExecutor.isReturnedRowDecodeFailure(insertFailure))
            {
                throw new CommitIntegrityError(
                    PersistedSubject.tableNameOf(binding.table),
                    "the INSERT returned a row that could not be decoded as the table declares its columns (this error's cause says why)",
                    false,
                    { cause: insertFailure }
                );
            }

            throw insertFailure;
        }
    }

    /**
     * Whether a statement's failure came from reading the rows it
     * returned, not from running it: a cell the driver's pinned type
     * parsers cannot represent, one the declared decode cannot carry, or
     * an encrypted cell that does not decrypt. Each is raised only once
     * the server has answered. A failure raised before the statement is
     * sent — a `QueryBuildError` as it compiles — must never be one: that
     * INSERT has not run, so its writes stay staged.
     */
    private static isReturnedRowDecodeFailure(statementFailure: unknown): boolean
    {
        return statementFailure instanceof UnrepresentableTemporalValueError
            || statementFailure instanceof UnrepresentableNumericValueError
            || statementFailure instanceof ColumnDecryptionError;
    }

    /**
     * Keeps the keys an INSERT returned, which later INSERTs of the same
     * attempt fill their parts' via cells from, beside the executed
     * writes.
     */
    private static recordInsertedKeys(
        executedInserts: readonly ExecutedInsert[],
        insertedKeys: Map<object, RecordedKey>,
        executedWrites: ExecutedWrite[]
    ): void
    {
        for (const executedInsert of executedInserts)
        {
            insertedKeys.set(executedInsert.write.stagedObject, executedInsert.storedKey);
            executedWrites.push(executedInsert);
        }
    }

    /** The INSERT's query, built now when it was waiting for its owners' keys. */
    private static queryOf(insertQuery: InsertQuery, insertedKeys: InsertedKeys): ReturningQuery<DatabaseRow>
    {
        return insertQuery.state === "built" ? insertQuery.query : insertQuery.build(insertedKeys);
    }

    /**
     * The statements for a plan, in its order: a table's inserts that
     * hold their keys as multi-row INSERTs, then the rest one per row
     * in staging order — a row whose key the database fills can only be
     * matched to its object by going alone — one UPDATE per object, a
     * table's deletes as one DELETE, or as several over a composite key,
     * and one DELETE per removed owner's part table. A multi-row INSERT
     * takes as many rows as 65,535 parameters hold at one per column its
     * table declares, and a composite-key DELETE as many as they hold at
     * one per key column (`splitWithinBindLimit()`). A table whose
     * repository declares duplicate translations inserts one row per
     * statement, so a violation names its object.
     */
    private static prepareStatements(plan: WritesCommitPlan, connection: DatabaseConnection): readonly CommitStatement[]
    {
        const statements: CommitStatement[] = [];

        for (const group of CommitExecutor.groupByOperationAndTable(plan.writes))
        {
            // A group holds one operation, so one of these is non-empty.
            const inserts = group.filter((write): write is PlannedInsert => write.operation === "insert");
            const updates = group.filter((write): write is PlannedUpdate => write.operation === "update");
            const deletes = group.filter((write): write is PlannedDelete => write.operation === "delete");
            const partDeletes = group.filter((write): write is PlannedPartsDelete => write.operation === "delete-parts");

            const [firstDelete, ...laterDeletes] = deletes;

            for (const bindingInserts of CommitExecutor.groupByBinding(inserts))
            {
                statements.push(...CommitExecutor.prepareInserts(bindingInserts, connection));
            }

            statements.push(...updates.map((write) => CommitExecutor.prepareUpdate(write, connection)));

            if (firstDelete !== undefined)
            {
                statements.push(...CommitExecutor.prepareDeletes([firstDelete, ...laterDeletes], connection));
            }

            statements.push(...partDeletes.map((write) => CommitExecutor.preparePartsDelete(write, connection)));
        }

        return statements;
    }

    /**
     * One binding's INSERTs into a table. `writes` all share one binding,
     * so they match returned rows and translate violations alike. The
     * rows that hold their keys share multi-row INSERTs, each taking as
     * many rows as 65,535 parameters hold at one per column the table
     * declares. No row binds more, since every cell is a value or, for a
     * column the row leaves out, `default`; a statement whose rows leave
     * columns out binds fewer.
     */
    private static prepareInserts(writes: BindingInserts, connection: DatabaseConnection): readonly CommitStatement[]
    {
        const batchesKeyedRows = writes[0].binding.duplicates.insertsOneRowPerStatement === false;
        const batchedWrites = batchesKeyedRows
            ? writes.filter((write): write is KeyedInsert => write.heldKey !== null)
            : [];
        const singleWrites = batchesKeyedRows ? writes.filter((write) => write.heldKey === null) : writes;
        const statements: CommitStatement[] = [];
        const [firstBatchedWrite, ...laterBatchedWrites] = batchedWrites;

        if (firstBatchedWrite !== undefined)
        {
            const parametersPerRow = firstBatchedWrite.binding.table.columns.length;

            for (const statementWrites of CommitExecutor.splitWithinBindLimit([firstBatchedWrite, ...laterBatchedWrites], parametersPerRow))
            {
                statements.push({
                    kind: "insert-keyed-rows",
                    binding: firstBatchedWrite.binding,
                    writes: statementWrites,
                    query: CommitExecutor.insertQuery(statementWrites, connection),
                });
            }
        }

        for (const write of singleWrites)
        {
            statements.push({ kind: "insert-one-row", write: write, query: CommitExecutor.insertQuery([write], connection) });
        }

        return statements;
    }

    /**
     * The INSERT of these rows into their table, built now unless a row's
     * via cell waits for an owner's INSERT in this commit. Each row
     * already holds the times the commit stamps, so the builder adds none
     * of its own.
     */
    private static insertQuery(writes: BindingInserts, connection: DatabaseConnection): InsertQuery
    {
        const buildQuery = (insertedKeys: InsertedKeys): ReturningQuery<DatabaseRow> =>
            connection.insert(writes[0].binding.tableReference)
                .values(writes.map((write) => CommitExecutor.valuesWithOwnerKey(write, insertedKeys)) as never)
                .returning() as ReturningQuery<DatabaseRow>;

        if (writes.some((write) => write.parentLink !== null))
        {
            return { state: "waiting-for-owner-keys", build: buildQuery };
        }

        return { state: "built", query: buildQuery(new Map()) };
    }

    /**
     * What a row's INSERT sends: its planned values, and for a part whose
     * owner is new, the via cell its owner's INSERT returned. The via
     * column's foreign key orders the owner's table first, so the owner's
     * key is here by then; were it not, the via column, which is NOT NULL,
     * would refuse the row.
     */
    private static valuesWithOwnerKey(write: PlannedInsert, insertedKeys: InsertedKeys): WriteShape
    {
        const parentLink = write.parentLink;
        const ownerKey = parentLink === null ? undefined : insertedKeys.get(parentLink.owner);

        if (parentLink === null || ownerKey === undefined)
        {
            return write.values;
        }

        return {
            ...write.values,
            [parentLink.viaPropertyName]: ownerKey.cells[parentLink.ownerKeyPropertyName] as DatabaseValue,
        };
    }

    /**
     * A table's INSERTs split by binding, each group in staging order and
     * the groups in the order their first write was staged.
     */
    private static groupByBinding(writes: readonly PlannedInsert[]): readonly BindingInserts[]
    {
        const groups = new Map<PersistenceBinding, [PlannedInsert, ...PlannedInsert[]]>();

        for (const write of writes)
        {
            const matchingGroup = groups.get(write.binding);

            if (matchingGroup === undefined)
            {
                groups.set(write.binding, [write]);
            }
            else
            {
                matchingGroup.push(write);
            }
        }

        return [...groups.values()];
    }

    /**
     * The DELETE of a removed owner's part rows: every row whose via cell
     * holds one of the selected owners' keys.
     */
    private static preparePartsDelete(write: PlannedPartsDelete, connection: DatabaseConnection): CommitStatement
    {
        const query = connection.delete(write.binding.tableReference)
            .where(CommitExecutor.ownedBy(write.selection, connection));

        return { kind: "delete-part-rows", write: write, execute: async () => await query.execute() };
    }

    /**
     * The condition a selection's part rows meet: a via cell holding one
     * of the owner keys given, or one of the keys of the owner rows
     * selected in turn. Those owner rows are read whether retired or not,
     * since a retired owner's parts still go with it.
     */
    private static ownedBy(selection: PartRowSelection, connection: DatabaseConnection): BooleanExpression<string>
    {
        // A table reference carries one column object per declared
        // property, and the via column is one of the part table's.
        const viaColumn = Reflect.get(selection.partTable, selection.viaPropertyName) as Expression<DatabaseValue, string, boolean>;
        const owners = selection.owners;

        if (owners.kind === "key-values")
        {
            return viaColumn.in(owners.keyValues);
        }

        const ownerTable = owners.ownerSelection.partTable;
        const ownerKeyColumn = Reflect.get(ownerTable, owners.ownerKeyPropertyName) as Expression<DatabaseValue, string, boolean>;

        // The plan holds these tables as `AnyTable`, so the builder cannot
        // type the projection or the condition from their declarations;
        // the subquery is typed by hand as what it is: one column, the
        // owner's key.
        const ownerKeys = connection.from(ownerTable)
            .withTrashed()
            .select(ownerKeyColumn as never)
            .where(CommitExecutor.ownedBy(owners.ownerSelection, connection) as never);

        return viaColumn.in(ownerKeys as unknown as SingleColumnQuery<DatabaseValue | null, never>);
    }

    /**
     * One object's UPDATE, found by the key recorded at load: its changed
     * columns and the values the commit writes itself, and on a versioned
     * repository the version moved on — `version + 1`, so it never moves
     * back — with the loaded version required when the write is checked.
     * A retirement also requires the row to be live, so it never moves
     * the time a row was retired at.
     */
    private static prepareUpdate(write: PlannedUpdate, connection: DatabaseConnection): CommitStatement
    {
        const versioning = write.versioning;
        const assignments: Record<string, unknown> = { ...write.changedValues, ...write.managedValues };
        const softDeletePropertyName = write.binding.managedColumns.softDelete;
        let condition = write.binding.whereKey(write.entry.record.key);

        if (write.isRetirement && softDeletePropertyName !== null)
        {
            const softDeleteColumn = Reflect.get(write.binding.tableReference, softDeletePropertyName) as Expression<unknown, string>;

            condition = and(condition, softDeleteColumn.isNull());
        }

        if (versioning !== null)
        {
            // A table reference carries one column object per declared
            // property, and the version is one of its integer columns.
            const versionColumn = Reflect.get(write.binding.tableReference, versioning.columnPropertyName) as NumericExpression<number, string>;

            assignments[versioning.columnPropertyName] = versionColumn.plus(1);

            if (versioning.isChecked)
            {
                condition = and(condition, versionColumn.eq(versioning.loadedVersion as number));
            }
        }

        // The plan sets the managed columns itself — the commit's one time,
        // and the version as this UPDATE moves it — and the builder never
        // adds a column a statement already sets.
        const query = connection.update(write.binding.tableReference)
            .set(assignments as never)
            .where(condition);

        return { kind: "update", write: write, execute: async () => await query.execute() };
    }

    /**
     * A table's DELETEs, found by the keys recorded at load. A scalar
     * one-column key binds every key as one array. An array-valued or
     * composite key binds a parameter per key column for each row, so
     * its rows are split into DELETEs within the parameter limit.
     */
    private static prepareDeletes(
        writes: readonly [PlannedDelete, ...PlannedDelete[]],
        connection: DatabaseConnection
    ): readonly CommitStatement[]
    {
        const [firstWrite] = writes;
        const keyColumnCount = firstWrite.binding.table.primaryKey.length;
        const hasArrayKey = firstWrite.binding.table.columns.some(
            (column) => firstWrite.binding.table.primaryKey.includes(column.propertyName) && column.definition.family === ColumnFamily.Array
        );
        const statementWrites = keyColumnCount === 1 && hasArrayKey === false
            ? [writes]
            : CommitExecutor.splitWithinBindLimit(writes, keyColumnCount);

        return statementWrites.map((deletedWrites): CommitStatement =>
        {
            const query = connection.delete(firstWrite.binding.tableReference)
                .where(firstWrite.binding.whereAnyKey(deletedWrites.map((write) => write.entry.record.key)));

            return { kind: "delete-rows", binding: firstWrite.binding, writes: deletedWrites, execute: async () => await query.execute() };
        });
    }

    /**
     * Splits a table's writes, in their order, into the groups one
     * statement each sends, so no statement binds more than the 65,535
     * parameters Postgres's protocol can count: with each write binding
     * at most `parametersPerWrite`, a group takes 65,535 divided by that,
     * rounded down. The query builder refuses a statement past the
     * limit, so the commit must never build one.
     */
    private static splitWithinBindLimit<WriteType>(
        writes: readonly [WriteType, ...WriteType[]],
        parametersPerWrite: number
    ): readonly (readonly [WriteType, ...WriteType[]])[]
    {
        const writesPerStatement = Math.floor(PostgresDialect.MAXIMUM_BIND_PARAMETERS / parametersPerWrite);
        const groups: [WriteType, ...WriteType[]][] = [];

        for (const write of writes)
        {
            const latestGroup = groups.at(-1);

            if (latestGroup !== undefined && latestGroup.length < writesPerStatement)
            {
                latestGroup.push(write);
            }
            else
            {
                groups.push([write]);
            }
        }

        return groups;
    }

    /**
     * Splits the plan's writes into groups, each holding every write of
     * one operation on one table, so `prepareStatements()` can send a
     * table's inserts in multi-row INSERTs and its deletes in one
     * DELETE, or several where the parameter limit calls for them,
     * rather than one statement per row:
     *
     * ```
     * insert authors, insert authors, insert books, update authors, delete books
     * → [insert authors ×2] [insert books] [update authors] [delete books]
     * ```
     *
     * Only neighbouring writes join a group, so the statements keep the
     * plan's order, which the foreign keys need: a referenced table's
     * INSERTs before those of the tables that reference it, and DELETEs
     * the other way round. That still gives one group per operation and
     * table, because the plan lists each operation's writes table by
     * table: one table's writes for one operation are always neighbours.
     */
    private static groupByOperationAndTable(writes: readonly PlannedWrite[]): readonly (readonly PlannedWrite[])[]
    {
        const groups: PlannedWrite[][] = [];

        for (const write of writes)
        {
            const latestGroup = groups.at(-1);
            const groupWrite = latestGroup?.[0];

            if (
                latestGroup !== undefined
                && groupWrite?.operation === write.operation
                && groupWrite.binding.table === write.binding.table
            )
            {
                latestGroup.push(write);
            }
            else
            {
                groups.push([write]);
            }
        }

        return groups;
    }

    /**
     * A multi-row INSERT must return exactly the keys it sent, each once,
     * compared in the form the server stores them, so a key sent spelled
     * another way the server reads — an uppercase uuid — meets the
     * server's own spelling of it; each row then goes to the write whose
     * object holds its key, never to a write by position.
     */
    private static matchRowsByKey(
        statement: Extract<CommitStatement, { readonly kind: "insert-keyed-rows" }>,
        returnedRows: readonly DatabaseRow[],
        insideTransaction: boolean
    ): readonly ExecutedInsert[]
    {
        const tableName = PersistedSubject.tableNameOf(statement.binding.table);

        if (returnedRows.length !== statement.writes.length)
        {
            throw new CommitIntegrityError(
                tableName,
                `expected ${statement.writes.length} row(s) back from the INSERT, received ${returnedRows.length}`,
                insideTransaction
            );
        }

        const returnedRowsByKey = new Map<string, { readonly storedRow: DatabaseRow; readonly storedKey: RecordedKey }>();

        for (const returnedRow of returnedRows)
        {
            const returnedKey = statement.binding.readStoredKey(returnedRow);

            if (returnedKey === null || returnedRowsByKey.has(statement.binding.storedFormOfKey(returnedKey)))
            {
                throw new CommitIntegrityError(
                    tableName,
                    "the INSERT returned a row without its whole primary key, or one key twice",
                    insideTransaction
                );
            }

            returnedRowsByKey.set(statement.binding.storedFormOfKey(returnedKey), { storedRow: returnedRow, storedKey: returnedKey });
        }

        return statement.writes.map((write): ExecutedInsert =>
        {
            const returned = returnedRowsByKey.get(statement.binding.storedFormOfKey(write.heldKey));

            if (returned === undefined)
            {
                throw new CommitIntegrityError(
                    tableName,
                    "the INSERT returned primary keys other than the ones it sent",
                    insideTransaction
                );
            }

            return { operation: "insert", write: write, storedRow: returned.storedRow, storedKey: returned.storedKey };
        });
    }

    /**
     * A single-row INSERT must return exactly one row holding its primary
     * key — the key it sent, when the object held one, compared in the
     * form the server stores it.
     */
    private static requireOneStoredRow(
        write: PlannedInsert,
        returnedRows: readonly DatabaseRow[],
        insideTransaction: boolean
    ): ExecutedInsert
    {
        const [storedRow, ...extraRows] = returnedRows;
        const storedKey = storedRow === undefined ? null : write.binding.readStoredKey(storedRow);

        if (storedRow === undefined || storedKey === null || extraRows.length > 0)
        {
            throw new CommitIntegrityError(
                PersistedSubject.tableNameOf(write.binding.table),
                `expected the INSERT to return one row holding its primary key, received ${returnedRows.length} row(s)`,
                insideTransaction
            );
        }

        if (write.heldKey !== null && write.binding.storedFormOfKey(write.heldKey) !== write.binding.storedFormOfKey(storedKey))
        {
            throw new CommitIntegrityError(
                PersistedSubject.tableNameOf(write.binding.table),
                "the INSERT returned a primary key other than the one it sent",
                insideTransaction
            );
        }

        return { operation: "insert", write: write, storedRow: storedRow, storedKey: storedKey };
    }

    private static requireOneUpdatedRow(write: PlannedUpdate, affectedRowCount: number, insideTransaction: boolean): void
    {
        if (affectedRowCount === 0)
        {
            throw new StaleEntityError(
                "update-affected-no-row",
                PersistedSubject.tableNameOf(write.binding.table),
                PersistedSubject.entityNameOf(write.stagedObject, write.binding.mapping),
                write.versioning?.isChecked === true
            );
        }

        if (affectedRowCount > 1)
        {
            throw new CommitIntegrityError(
                PersistedSubject.tableNameOf(write.binding.table),
                `expected the UPDATE to affect one row, it affected ${affectedRowCount}`,
                insideTransaction
            );
        }
    }

    /** Rows already gone are no failure; more rows than were named are. */
    private static requireNoExtraDeletedRows(
        statement: Extract<CommitStatement, { readonly kind: "delete-rows" }>,
        affectedRowCount: number,
        insideTransaction: boolean
    ): void
    {
        if (affectedRowCount > statement.writes.length)
        {
            throw new CommitIntegrityError(
                PersistedSubject.tableNameOf(statement.binding.table),
                `expected the DELETE to affect at most ${statement.writes.length} row(s), it affected ${affectedRowCount}`,
                insideTransaction
            );
        }
    }

    /**
     * Writes for one connection inside a transaction on another cannot
     * join it, and committing them apart from it would break the
     * atomicity the transaction was opened for.
     */
    private static requireNoTransactionOnAnotherConnection(connectionName: string): void
    {
        const surroundingSession = TransactionScope.innermostActiveSession();

        if (surroundingSession !== null)
        {
            throw new CommitSpansConnectionsError({
                reason: "ambient-transaction",
                transactionConnectionName: surroundingSession.connectionName,
                stagedConnectionName: connectionName,
            });
        }
    }

    /**
     * A commit cannot flush into a transaction opened with `readOnly:
     * true`: the server refuses its writes to every table but a
     * temporary one, and on a replica those too. A transaction on the
     * read side is always one: only one opened with `readOnly: true` is
     * routed there, and `db().read` refuses to open one without it. The
     * mode is read from how the transaction was opened, so one that its
     * own SQL makes read-only (`SET TRANSACTION READ ONLY` through
     * `unsafeRaw()`) is flushed into, and the server refuses the writes.
     */
    private static requireReadWriteTransaction(session: TransactionSession): void
    {
        if (session.beginModes.readOnly)
        {
            throw new CommitInReadOnlyTransactionError(session.connectionName, session.side);
        }
    }

    /**
     * Refuses a commit or upsert beside a `beginTransaction()` handle still open on
     * its connection anywhere in the request: in this invocation's frame,
     * or in a frame it was opened in, such as the HTTP handler that
     * called this command in-process. Those writes would not be
     * part of that transaction.
     */
    public async requireNoOpenManualTransaction(connectionName: string): Promise<void>
    {
        for (const frame of RequestScope.liveFrameChain())
        {
            const requestState = await this.container.resolve(DatabaseRequestState, frame.requestScopedInstanceStore);

            if (requestState.hasOpenManualTransactionOn(connectionName))
            {
                throw new ManualTransactionOpenError(connectionName);
            }
        }
    }
}
