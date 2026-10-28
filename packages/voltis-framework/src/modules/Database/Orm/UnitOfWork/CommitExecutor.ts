import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import { CommitIntegrityError } from "@voltis/modules/Database/Errors/CommitIntegrityError";
import { CommitSpansConnectionsError } from "@voltis/modules/Database/Errors/CommitSpansConnectionsError";
import { ConnectionLostError } from "@voltis/modules/Database/Errors/ConnectionLostError";
import { ManualTransactionOpenError } from "@voltis/modules/Database/Errors/ManualTransactionOpenError";
import { StaleEntityError } from "@voltis/modules/Database/Errors/StaleEntityError";
import { UniqueViolationError } from "@voltis/modules/Database/Errors/UniqueViolationError";
import { DatabaseRequestState } from "@voltis/modules/Database/Internal/DatabaseRequestState";
import { getGlobalDatabaseManager } from "@voltis/modules/Database/Internal/GlobalDatabaseManagerAccessor";
import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";
import type { CommitPlan } from "@voltis/modules/Database/Orm/Types/CommitPlan";
import type { ExecutedWrite } from "@voltis/modules/Database/Orm/Types/ExecutedWrite";
import type { PartRowSelection } from "@voltis/modules/Database/Orm/Types/PartRowSelection";
import type { PersistenceBinding } from "@voltis/modules/Database/Orm/Types/PersistenceBinding";
import type { PlannedWrite } from "@voltis/modules/Database/Orm/Types/PlannedWrite";
import type { RecordedKey } from "@voltis/modules/Database/Orm/Types/RecordedKey";
import type { WriteShape } from "@voltis/modules/Database/Orm/Types/WriteShape";
import type { CommitApplier } from "@voltis/modules/Database/Orm/UnitOfWork/CommitApplier";
import { RollbackJournal } from "@voltis/modules/Database/Orm/UnitOfWork/RollbackJournal";
import type { UnitOfWorkState } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkState";
import type { ReturningQuery } from "@voltis/modules/Database/Query/Builders/ReturningQuery";
import type { BooleanExpression, Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import type { NumericExpression } from "@voltis/modules/Database/Query/Expressions/NumericExpression";
import type { SingleColumnQuery } from "@voltis/modules/Database/Query/Expressions/Types/SingleColumnQuery";
import { and } from "@voltis/modules/Database/Query/Helpers/and";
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
 * stand, and runs or queues the callbacks waiting for the commit.
 *
 * The shapes:
 *
 * - Inside a transaction on the writes' connection, the writes go in a
 *   flush: a savepoint scope that makes work from outside it wait
 *   rather than refusing it. A failed flush leaves the staged set
 *   intact and rolls back to its savepoint, so the transaction stays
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
 *   same statements.
 *
 * Refused before any SQL: a commit inside a transaction whose writes
 * belong to a connection with no transaction open on it
 * (`CommitSpansConnectionsError`), and a commit beside a
 * `beginTransaction()` handle open on the writes' connection in this
 * request (`ManualTransactionOpenError`).
 */
export class CommitExecutor
{
    public static readonly displayName: string = "CommitExecutor";

    private readonly applier: CommitApplier;
    private readonly afterCommitHookFailureMode: AfterCommitHookFailureMode;
    private readonly container: ServiceContainer;

    public constructor(applier: CommitApplier, afterCommitHookFailureMode: AfterCommitHookFailureMode, container: ServiceContainer)
    {
        this.applier = applier;
        this.afterCommitHookFailureMode = afterCommitHookFailureMode;
        this.container = container;
    }

    public async run(plan: CommitPlan, state: UnitOfWorkState): Promise<void>
    {
        if (plan.outcome === "nothing-to-write")
        {
            await this.finishWithNothingToWrite(plan, state);

            return;
        }

        const ambientSession = TransactionScope.activeSessionFor(plan.connectionName);

        if (ambientSession === null)
        {
            CommitExecutor.requireNoTransactionOnAnotherConnection(plan.connectionName);
        }

        await this.requireNoOpenManualTransaction(plan.connectionName);

        const statements = CommitExecutor.prepareStatements(plan, getGlobalDatabaseManager().connection(plan.connectionName));

        if (ambientSession !== null)
        {
            await this.flushInTransaction(plan, statements, state, ambientSession);

            return;
        }

        const [onlyStatement, ...laterStatements] = statements;

        if (onlyStatement !== undefined && laterStatements.length === 0)
        {
            await this.runAlone(plan, onlyStatement, state);

            return;
        }

        await this.runInOwnTransaction(plan, statements, state);
    }

    /**
     * A commit with nothing to write takes its entries out of the staged
     * set and runs its callbacks now — or, inside a transaction, queues
     * them for its COMMIT.
     */
    private async finishWithNothingToWrite(plan: NothingToWritePlan, state: UnitOfWorkState): Promise<void>
    {
        state.stagedSet.clearCommitted(plan.committedEntries);

        const callbacks = state.takeAfterCommitCallbacks();
        const surroundingSession = TransactionScope.innermostActiveSession();

        if (surroundingSession !== null)
        {
            for (const callback of callbacks)
            {
                surroundingSession.queueAfterCommitHook(callback);
            }

            return;
        }

        await AfterCommitHookRunner.run(callbacks, this.afterCommitHookFailureMode, null);
    }

    private async flushInTransaction(
        plan: WritesCommitPlan,
        statements: readonly CommitStatement[],
        state: UnitOfWorkState,
        session: TransactionSession
    ): Promise<void>
    {
        const executedWrites = await session.runner.runFlushScope(
            session,
            async () => await CommitExecutor.runStatements(statements, true)
        );

        // The flush released: its writes stand inside the transaction,
        // and this code runs again in the scope of whoever called
        // commit(), which owns the journal's undo and the callbacks.
        this.applier.apply(plan, executedWrites, state, RollbackJournal.forTransaction(session, state));

        for (const callback of state.takeAfterCommitCallbacks())
        {
            session.queueAfterCommitHook(callback);
        }
    }

    private async runAlone(plan: WritesCommitPlan, statement: CommitStatement, state: UnitOfWorkState): Promise<void>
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
                this.abandonLostCommit(plan, [], state);
            }

            // A lone statement whose answer did not match the plan has run,
            // and its writes stand, so they must not be written again.
            if (statementFailure instanceof CommitIntegrityError && statementFailure.rolledBack === false)
            {
                CommitExecutor.abandonMismatchedCommit(plan, state);
            }

            throw statementFailure;
        }

        this.applier.apply(plan, executedWrites, state, RollbackJournal.forStandingCommit(state));
        await AfterCommitHookRunner.run(state.takeAfterCommitCallbacks(), this.afterCommitHookFailureMode, plan.connectionName);
    }

    /**
     * A commit whose lone statement ran but answered other than the plan
     * expected: its writes stand, so the commit's staged writes leave the
     * staged set and its callbacks are dropped, as a lost commit's are,
     * and a retried `commit()` writes nothing twice. Nothing is applied
     * to the objects, since the answer cannot be trusted to describe
     * their rows. `CommitIntegrityError`, which says so, propagates.
     */
    private static abandonMismatchedCommit(plan: WritesCommitPlan, state: UnitOfWorkState): void
    {
        state.stagedSet.clearCommitted(plan.committedEntries);
        state.takeAfterCommitCallbacks();
    }

    private async runInOwnTransaction(
        plan: WritesCommitPlan,
        statements: readonly CommitStatement[],
        state: UnitOfWorkState
    ): Promise<void>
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
                this.abandonLostCommit(plan, attemptWrites, state);
            }

            throw transactionFailure;
        }

        this.applier.apply(plan, executedWrites, state, RollbackJournal.forStandingCommit(state));
        await AfterCommitHookRunner.run(state.takeAfterCommitCallbacks(), this.afterCommitHookFailureMode, plan.connectionName);
    }

    /**
     * A commit whose answer was lost with the connection, so whether its
     * writes stand is unknown: rather than risk writing anything twice,
     * the unit of work treats the inserts whose rows came back as
     * stored, clears the commit's staged writes, and drops its
     * callbacks, which belong to a commit that may not have happened.
     * The error propagates.
     */
    private abandonLostCommit(plan: WritesCommitPlan, executedWrites: readonly ExecutedWrite[], state: UnitOfWorkState): void
    {
        const trackedInsertCount = this.applier.applyLostCommit(plan, executedWrites, state);
        const droppedCallbackCount = state.takeAfterCommitCallbacks().length;

        log().channel("Database").warn(
            `commit() lost its connection on '${plan.connectionName}' after its writes were sent, so whether they ` +
            `stand is unknown. Its ${plan.committedEntries.length} staged write(s) are cleared, so a retried ` +
            `commit() writes nothing twice; ${trackedInsertCount} inserted object(s) are tracked as stored, so one ` +
            `that never landed fails with StaleEntityError on its next update; ${droppedCallbackCount} afterCommit ` +
            `callback(s) were dropped.`,
            {
                connection: plan.connectionName,
                stagedWriteCount: plan.committedEntries.length,
                trackedInsertCount: trackedInsertCount,
                droppedCallbackCount: droppedCallbackCount,
            }
        );
    }

    /**
     * Runs the statements in order, checks every answer against the
     * plan, and returns each write they ran with what it got back. A
     * unique violation becomes what the written object's repository
     * translates it to. `insideTransaction` says whether a failure rolls
     * the writes back, which `CommitIntegrityError` reports.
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
                    const returnedRows = await CommitExecutor.translatingDuplicates(
                        async () => await CommitExecutor.queryOf(statement.query, insertedKeys).get(),
                        statement.binding,
                        firstWrite.stagedObject,
                        "insert"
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
                    const returnedRows = await CommitExecutor.translatingDuplicates(
                        async () => await CommitExecutor.queryOf(statement.query, insertedKeys).get(),
                        statement.write.binding,
                        statement.write.stagedObject,
                        "insert"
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
     * hold their keys as one multi-row INSERT, then the rest one per row
     * in staging order — a row whose key the database fills can only be
     * matched to its object by going alone — one UPDATE per object, a
     * table's deletes as one DELETE, and one DELETE per removed owner's
     * part table. A table whose repository declares duplicate
     * translations inserts one row per statement, so a violation names
     * its object.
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
                statements.push(CommitExecutor.prepareDeletes([firstDelete, ...laterDeletes], connection));
            }

            statements.push(...partDeletes.map((write) => CommitExecutor.preparePartsDelete(write, connection)));
        }

        return statements;
    }

    /**
     * One binding's INSERTs into a table. `writes` all share one binding,
     * so they match returned rows and translate violations alike.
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
            statements.push({
                kind: "insert-keyed-rows",
                binding: firstBatchedWrite.binding,
                writes: [firstBatchedWrite, ...laterBatchedWrites],
                query: CommitExecutor.insertQuery([firstBatchedWrite, ...laterBatchedWrites], connection),
            });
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

    private static prepareDeletes(
        writes: readonly [PlannedDelete, ...PlannedDelete[]],
        connection: DatabaseConnection
    ): CommitStatement
    {
        const [firstWrite] = writes;
        const query = connection.delete(firstWrite.binding.tableReference)
            .where(firstWrite.binding.whereAnyKey(writes.map((write) => write.entry.record.key)));

        return { kind: "delete-rows", binding: firstWrite.binding, writes: writes, execute: async () => await query.execute() };
    }

    /**
     * Splits the plan's writes into groups, each holding every write of
     * one operation on one table, so `prepareStatements()` can send a
     * table's inserts as one multi-row INSERT and its deletes as one
     * DELETE, rather than one statement per row:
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
     * Refuses a commit beside a `beginTransaction()` handle still open on
     * its connection anywhere in the request: in this invocation's frame,
     * or in a frame it was opened in, such as the HTTP handler that
     * called this command in-process. The commit's writes would not be
     * part of that transaction.
     */
    private async requireNoOpenManualTransaction(connectionName: string): Promise<void>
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
