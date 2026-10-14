import { CommitSpansConnectionsError } from "@voltis/modules/Database/Errors/CommitSpansConnectionsError";
import { ImmutableColumnChangedError } from "@voltis/modules/Database/Errors/ImmutableColumnChangedError";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { DomainBridge } from "@voltis/modules/Database/Orm/Internal/DomainBridge";
import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";
import type { CommitPlan } from "@voltis/modules/Database/Orm/Types/CommitPlan";
import type { PlannedWrite } from "@voltis/modules/Database/Orm/Types/PlannedWrite";
import type { StagedEntry } from "@voltis/modules/Database/Orm/Types/StagedEntry";
import type { TrackedObjectEntry } from "@voltis/modules/Database/Orm/Types/TrackedObjectEntry";
import type { WriteShape } from "@voltis/modules/Database/Orm/Types/WriteShape";
import type { UnitOfWorkState } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkState";
import type { WriteOrder } from "@voltis/modules/Database/Orm/UnitOfWork/WriteOrder";
import { WriteShapeSnapshot } from "@voltis/modules/Database/Orm/UnitOfWork/WriteShapeSnapshot";
import type { TableDefinition } from "@voltis/modules/Database/Schema/TableDefinition";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
import type { ImmutableColumnKind } from "@voltis/modules/Database/Types/ImmutableColumnKind";

/**
 * Turns the entries a commit takes from the staged set into its writes,
 * with no IO, so every refusal fires before any SQL is sent. Each
 * object is classified again, since its key can change after it was
 * staged; a tracked object's write shape is compared with its snapshot,
 * and a changed key or generated column refused; the writes are ordered,
 * and the one connection they go through found.
 *
 * Each write shape is read once, here, and copied — for an aggregate,
 * its repository's `toRow()` runs now, so an entity holding another's
 * unassigned database key fails before any SQL — so the plan holds what
 * is written, whatever the object does while the commit runs.
 */
export class CommitPlanner
{
    public static readonly displayName: string = "CommitPlanner";

    private readonly writeOrder: WriteOrder;

    /**
     * Each table's generated columns, by property name: the columns the
     * database computes (an identity generated always, or a
     * `.generatedAs(...)` expression), so no write may name them.
     * `planUpdate()` reads it to refuse a tracked object whose generated
     * column differs from its snapshot with `ImmutableColumnChangedError`,
     * since that change could never be written.
     *
     * Property names, not SQL column names, because the write shape and
     * the snapshot it is compared against are keyed by property. Filled
     * the first time a commit plans an update to the table and reused by
     * every commit after: which columns are generated is fixed when the
     * table's declaration loads. Keyed weakly, so it never holds a table
     * alive.
     */
    private readonly generatedColumnsByTable: WeakMap<TableDefinition, ReadonlySet<string>> = new WeakMap();

    public constructor(writeOrder: WriteOrder)
    {
        this.writeOrder = writeOrder;
    }

    /**
     * The plan for the entries one commit takes, in staging order, from
     * `owner`'s staged set. `connectionNameOf` names the connection a
     * table's writes go through.
     */
    public plan(
        committedEntries: readonly StagedEntry[],
        owner: UnitOfWorkState,
        connectionNameOf: (table: TableDefinition) => string
    ): CommitPlan
    {
        const writes = committedEntries.flatMap((entry) => this.planEntry(entry, owner));
        const [firstWrite, ...laterWrites] = writes;

        if (firstWrite === undefined)
        {
            return { outcome: "nothing-to-write", committedEntries: committedEntries };
        }

        return {
            outcome: "writes",
            committedEntries: committedEntries,
            connectionName: CommitPlanner.requireOneConnection(firstWrite, laterWrites, connectionNameOf),
            writes: this.writeOrder.order(writes),
        };
    }

    /**
     * An entry's writes: an INSERT of a new object, an UPDATE of a
     * tracked object's changed columns — none when nothing changed — or
     * a tracked object's DELETE.
     */
    private planEntry(entry: StagedEntry, owner: UnitOfWorkState): readonly PlannedWrite[]
    {
        const classification = owner.classify(entry.stagedObject, entry.binding);

        if (classification.persistence === "new")
        {
            // Removing a new object only takes back its staged insert, so
            // a new object is staged to be saved; one whose record went
            // after its removal was staged has nothing stored to delete.
            return entry.operation === "save" ? [this.planInsert(entry)] : [];
        }

        return entry.operation === "save"
            ? this.planUpdate(entry, classification.entry)
            : [CommitPlanner.planDelete(entry, classification.entry)];
    }

    private planInsert(entry: StagedEntry): PlannedWrite
    {
        // TODO: stamp the creation and update times when the repository
        // declares timestamps, and plan an aggregate's parts with its
        // root — land with the repository features and aggregate
        // repositories.
        const values = WriteShapeSnapshot.capture(entry.binding.readWriteShape(entry.stagedObject));

        CommitPlanner.requireDefinedValues(entry, values, "insert");

        return {
            operation: "insert",
            stagedObject: entry.stagedObject,
            binding: entry.binding,
            values: values,
            heldKey: entry.binding.readKey(entry.stagedObject),
        };
    }

    /**
     * A tracked object's UPDATE: the columns whose value differs from the
     * snapshot, or no write when none does. Refuses a key column that no
     * longer holds the key the object was loaded with, and a changed
     * generated column, since neither change could ever be written: the
     * UPDATE finds its row by the key recorded at load, and the database
     * computes a generated column.
     */
    private planUpdate(entry: StagedEntry, trackedEntry: TrackedObjectEntry): readonly PlannedWrite[]
    {
        const record = trackedEntry.record;
        const [changedKeyColumn] = entry.binding.changedKeyColumns(entry.stagedObject, record.key);

        if (changedKeyColumn !== undefined)
        {
            throw CommitPlanner.immutableColumnChanged(entry, changedKeyColumn, "primary-key");
        }

        const writeShape = WriteShapeSnapshot.capture(entry.binding.readWriteShape(entry.stagedObject));
        const keyPropertyNames = entry.binding.table.primaryKey;
        const generatedPropertyNames = this.generatedColumnsOf(entry.binding.table);
        const changedValues: Record<string, DatabaseValue | undefined> = {};

        for (const columnPropertyName of new Set([...Object.keys(writeShape), ...Object.keys(record.snapshot)]))
        {
            // The key was compared above, cell by cell against the record.
            if (keyPropertyNames.includes(columnPropertyName))
            {
                continue;
            }

            const currentValue = writeShape[columnPropertyName];

            if (DomainBridge.valuesEqual(currentValue, record.snapshot[columnPropertyName]))
            {
                continue;
            }

            if (generatedPropertyNames.has(columnPropertyName))
            {
                throw CommitPlanner.immutableColumnChanged(entry, columnPropertyName, "generated");
            }

            changedValues[columnPropertyName] = currentValue;
        }

        // TODO: check and move the version on a versioned repository, and
        // stamp the update time when it declares timestamps — land with
        // the repository features.
        if (Object.keys(changedValues).length === 0)
        {
            return [];
        }

        return [{
            operation: "update",
            stagedObject: entry.stagedObject,
            binding: entry.binding,
            entry: trackedEntry,
            changedValues: CommitPlanner.requireDefinedValues(entry, changedValues, "update"),
            writeShape: writeShape,
        }];
    }

    private static planDelete(entry: StagedEntry, trackedEntry: TrackedObjectEntry): PlannedWrite
    {
        if (entry.binding.table.softDeleteColumn !== null)
        {
            // TODO: a soft-delete table's removal becomes the UPDATE that
            // retires the row — lands with the repository features. Until
            // then it is refused rather than planned as a DELETE.
            throw new Error("Removing an object of a table that declares softDeletes is not implemented yet.");
        }

        // TODO: removing an aggregate root deletes its parts first — lands
        // with aggregate repositories.
        return { operation: "delete", stagedObject: entry.stagedObject, binding: entry.binding, entry: trackedEntry };
    }

    /**
     * The values with every cell holding a value: `undefined` is never
     * one, so a write planned with it is refused here, before any SQL,
     * as the query builder would refuse the statement.
     */
    private static requireDefinedValues(
        entry: StagedEntry,
        values: { readonly [columnPropertyName: string]: DatabaseValue | undefined },
        operation: "insert" | "update"
    ): WriteShape
    {
        const definedValues: Record<string, DatabaseValue> = {};

        for (const [columnPropertyName, value] of Object.entries(values))
        {
            if (value === undefined)
            {
                const subject = PersistedSubject.describe(
                    PersistedSubject.tableNameOf(entry.binding.table),
                    PersistedSubject.entityNameOf(entry.stagedObject, entry.binding.mapping)
                );
                const remedy = operation === "insert"
                    ? "leave the property out to let the column take its default, or set it to null for SQL NULL"
                    : "set it to null for SQL NULL";

                throw new QueryBuildError(
                    `commit() found column '${columnPropertyName}' of ${subject} undefined, and undefined is never a ` +
                    `value: ${remedy}`
                );
            }

            definedValues[columnPropertyName] = value;
        }

        return definedValues;
    }

    /**
     * The one connection the writes go through. Refused with
     * `CommitSpansConnectionsError` when their tables belong to more than
     * one: a commit is one transaction on one connection.
     */
    private static requireOneConnection(
        firstWrite: PlannedWrite,
        laterWrites: readonly PlannedWrite[],
        connectionNameOf: (table: TableDefinition) => string
    ): string
    {
        const connectionName = connectionNameOf(firstWrite.binding.table);
        const connectionNames = [connectionName];

        for (const write of laterWrites)
        {
            const laterConnectionName = connectionNameOf(write.binding.table);

            if (connectionNames.includes(laterConnectionName) === false)
            {
                connectionNames.push(laterConnectionName);
            }
        }

        if (connectionNames.length > 1)
        {
            throw new CommitSpansConnectionsError({ reason: "staged-writes", connectionNames: connectionNames });
        }

        return connectionName;
    }

    private static immutableColumnChanged(
        entry: StagedEntry,
        columnPropertyName: string,
        columnKind: ImmutableColumnKind
    ): ImmutableColumnChangedError
    {
        return new ImmutableColumnChangedError(
            PersistedSubject.tableNameOf(entry.binding.table),
            PersistedSubject.entityNameOf(entry.stagedObject, entry.binding.mapping),
            columnPropertyName,
            columnKind
        );
    }

    private generatedColumnsOf(table: TableDefinition): ReadonlySet<string>
    {
        const knownColumns = this.generatedColumnsByTable.get(table);

        if (knownColumns !== undefined)
        {
            return knownColumns;
        }

        const generatedColumns = new Set(
            table.columns.filter((column) => column.definition.isGenerated).map((column) => column.propertyName)
        );

        this.generatedColumnsByTable.set(table, generatedColumns);

        return generatedColumns;
    }
}
