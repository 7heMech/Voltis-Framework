import { CommitSpansConnectionsError } from "@voltis/modules/Database/Errors/CommitSpansConnectionsError";
import { ImmutableColumnChangedError } from "@voltis/modules/Database/Errors/ImmutableColumnChangedError";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { UntrackedRowError } from "@voltis/modules/Database/Errors/UntrackedRowError";
import { DomainBridge } from "@voltis/modules/Database/Orm/Internal/DomainBridge";
import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";
import { PartMembership } from "@voltis/modules/Database/Orm/Parts/PartMembership";
import type { CommitPlan } from "@voltis/modules/Database/Orm/Types/CommitPlan";
import type { OwnedPartBinding } from "@voltis/modules/Database/Orm/Types/OwnedPartBinding";
import type { OwnedPartsRefresh } from "@voltis/modules/Database/Orm/Types/OwnedPartsRefresh";
import type { ParentLink } from "@voltis/modules/Database/Orm/Types/ParentLink";
import type { PartRowSelection } from "@voltis/modules/Database/Orm/Types/PartRowSelection";
import type { PersistenceBinding } from "@voltis/modules/Database/Orm/Types/PersistenceBinding";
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

/** What planning one commit gathers as it goes. */
type PlanningWork = {
    readonly writes: PlannedWrite[];
    readonly ownedPartsRefreshes: OwnedPartsRefresh[];

    /** Every part this plan writes, so a part held twice is refused. */
    readonly plannedParts: Set<object>;
};

/**
 * Where a new object's via cell comes from: none, for an object that is
 * no part; its owner's key, known now; or its owner's INSERT in this
 * commit, which returns the key.
 */
type OwnerKeySource =
    | { readonly kind: "no-owner" }
    | { readonly kind: "known"; readonly viaPropertyName: string; readonly value: DatabaseValue }
    | { readonly kind: "inserted-owner"; readonly link: ParentLink };

/**
 * Turns the entries a commit takes from the staged set into its writes,
 * with no IO, so every refusal fires before any SQL is sent. Each
 * object is classified again, since its key can change after it was
 * staged; a tracked object's write shape is compared with its snapshot,
 * and a changed key or generated column refused; the writes are ordered,
 * and the one connection they go through found.
 *
 * An aggregate's parts are planned with it, by membership: a part the
 * owner holds that the unit of work does not track is inserted, its via
 * column filled with the owner's key; a tracked one is compared with its
 * snapshot; one the owner held when loaded but holds no longer is
 * deleted; and removing an owner deletes its parts first, by their via
 * column. The same runs at every level of nested parts.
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
        const work: PlanningWork = { writes: [], ownedPartsRefreshes: [], plannedParts: new Set() };

        for (const entry of committedEntries)
        {
            this.planEntry(entry, owner, work);
        }

        const [firstWrite, ...laterWrites] = work.writes;

        if (firstWrite === undefined)
        {
            return { outcome: "nothing-to-write", committedEntries: committedEntries };
        }

        return {
            outcome: "writes",
            committedEntries: committedEntries,
            connectionName: CommitPlanner.requireOneConnection(firstWrite, laterWrites, connectionNameOf),
            writes: this.writeOrder.order(work.writes),
            ownedPartsRefreshes: work.ownedPartsRefreshes,
        };
    }

    /**
     * An entry's writes: a new object's INSERT, a tracked object's UPDATE
     * of its changed columns — none when nothing changed — or a tracked
     * object's DELETE, each with its parts' writes.
     */
    private planEntry(entry: StagedEntry, owner: UnitOfWorkState, work: PlanningWork): void
    {
        const classification = owner.classify(entry.stagedObject, entry.binding);

        if (classification.persistence === "new")
        {
            // Removing a new object only takes back its staged insert, so
            // a new object is staged to be saved; one whose record went
            // after its removal was staged has nothing stored to delete.
            if (entry.operation === "save")
            {
                this.planNewObject(entry.stagedObject, entry.binding, { kind: "no-owner" }, owner, work);
            }

            return;
        }

        if (entry.operation === "save")
        {
            this.planTrackedObject(entry.stagedObject, entry.binding, classification.entry, owner, work);

            return;
        }

        this.planRemoval(entry.stagedObject, entry.binding, classification.entry, owner, work);
    }

    /**
     * A new object's INSERT, then its parts'. A part of a new owner is new
     * too: the owner owned nothing before, so a tracked object it holds
     * belongs to another owner.
     */
    private planNewObject(
        persistedObject: object,
        binding: PersistenceBinding,
        ownerKey: OwnerKeySource,
        owner: UnitOfWorkState,
        work: PlanningWork
    ): void
    {
        // TODO: stamp the creation and update times when the repository
        // declares timestamps — lands with the repository features.
        binding.requireInsertable(persistedObject);

        const writeShape = WriteShapeSnapshot.capture(binding.readWriteShape(persistedObject));
        const values = ownerKey.kind === "known" ? { ...writeShape, [ownerKey.viaPropertyName]: ownerKey.value } : writeShape;
        const heldKey = binding.readKey(persistedObject);
        const ownedChildren = PartMembership.childrenOf(binding, persistedObject);

        work.writes.push({
            operation: "insert",
            stagedObject: persistedObject,
            binding: binding,
            values: CommitPlanner.requireDefinedValues(persistedObject, binding, values, "insert"),
            writeShape: writeShape,
            heldKey: heldKey,
            parentLink: ownerKey.kind === "inserted-owner" ? ownerKey.link : null,
            ownedChildren: ownedChildren,
        });

        for (const ownedPart of binding.ownedParts)
        {
            for (const child of ownedChildren.get(ownedPart.name) ?? [])
            {
                CommitPlanner.requirePlannedOnce(child, ownedPart, work);

                if (owner.classify(child, ownedPart.binding).persistence === "tracked")
                {
                    throw CommitPlanner.partOwnedElsewhere(child, ownedPart);
                }

                this.planNewObject(child, ownedPart.binding, CommitPlanner.ownerKeyOf(persistedObject, heldKey, ownedPart), owner, work);
            }
        }
    }

    /**
     * A tracked object's UPDATE, then its parts' writes by membership: a
     * part it holds now that the unit of work does not track is inserted,
     * a tracked one is planned the same way, and one it held when loaded
     * but holds no longer is removed. A tracked part it did not hold when
     * loaded belongs to another owner, or to another of its parts.
     */
    private planTrackedObject(
        persistedObject: object,
        binding: PersistenceBinding,
        trackedEntry: TrackedObjectEntry,
        owner: UnitOfWorkState,
        work: PlanningWork
    ): void
    {
        work.writes.push(...this.planUpdate(persistedObject, binding, trackedEntry));

        if (binding.ownedParts.length === 0)
        {
            return;
        }

        const record = trackedEntry.record;
        const ownedNow = PartMembership.childrenOf(binding, persistedObject);

        for (const ownedPart of binding.ownedParts)
        {
            const loadedChildren = record.ownedChildren.get(ownedPart.name) ?? [];
            const currentChildren = ownedNow.get(ownedPart.name) ?? [];

            for (const child of currentChildren)
            {
                CommitPlanner.requirePlannedOnce(child, ownedPart, work);

                const childClassification = owner.classify(child, ownedPart.binding);

                if (childClassification.persistence === "new")
                {
                    this.planNewObject(child, ownedPart.binding, CommitPlanner.ownerKeyOf(persistedObject, record.key, ownedPart), owner, work);
                }
                else if (loadedChildren.includes(child))
                {
                    this.planTrackedObject(child, ownedPart.binding, childClassification.entry, owner, work);
                }
                else
                {
                    throw CommitPlanner.partOwnedElsewhere(child, ownedPart);
                }
            }

            for (const removedChild of loadedChildren.filter((loadedChild) => currentChildren.includes(loadedChild) === false))
            {
                const removedClassification = owner.classify(removedChild, ownedPart.binding);

                // A part whose record went since it was loaded has nothing
                // stored left to delete.
                if (removedClassification.persistence === "tracked")
                {
                    this.planRemoval(removedChild, ownedPart.binding, removedClassification.entry, owner, work);
                }
            }
        }

        if (PartMembership.isSame(record.ownedChildren, ownedNow) === false)
        {
            work.ownedPartsRefreshes.push({ entry: trackedEntry, ownedChildren: ownedNow });
        }
    }

    /**
     * A tracked object's UPDATE: the columns whose value differs from the
     * snapshot, or no write when none does. Refuses a key column that no
     * longer holds the key the object was loaded with, and a changed
     * generated column, since neither change could ever be written: the
     * UPDATE finds its row by the key recorded at load, and the database
     * computes a generated column.
     */
    private planUpdate(persistedObject: object, binding: PersistenceBinding, trackedEntry: TrackedObjectEntry): readonly PlannedWrite[]
    {
        const record = trackedEntry.record;
        const [changedKeyColumn] = binding.changedKeyColumns(persistedObject, record.key);

        if (changedKeyColumn !== undefined)
        {
            throw CommitPlanner.immutableColumnChanged(persistedObject, binding, changedKeyColumn, "primary-key");
        }

        const writeShape = WriteShapeSnapshot.capture(binding.readWriteShape(persistedObject));
        const keyPropertyNames = binding.table.primaryKey;
        const generatedPropertyNames = this.generatedColumnsOf(binding.table);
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
                throw CommitPlanner.immutableColumnChanged(persistedObject, binding, columnPropertyName, "generated");
            }

            changedValues[columnPropertyName] = currentValue;
        }

        // TODO: check and move the version on a versioned repository, and
        // stamp the update time when it declares timestamps — including for
        // an aggregate whose parts alone changed — land with the
        // repository features.
        if (Object.keys(changedValues).length === 0)
        {
            return [];
        }

        return [{
            operation: "update",
            stagedObject: persistedObject,
            binding: binding,
            entry: trackedEntry,
            changedValues: CommitPlanner.requireDefinedValues(persistedObject, binding, changedValues, "update"),
            writeShape: writeShape,
        }];
    }

    /**
     * A tracked object's DELETE, after its parts': every row of each part
     * table whose via column holds the object's key — rows added since
     * it was loaded included — the deepest parts first.
     */
    private planRemoval(
        persistedObject: object,
        binding: PersistenceBinding,
        trackedEntry: TrackedObjectEntry,
        owner: UnitOfWorkState,
        work: PlanningWork
    ): void
    {
        if (binding.table.softDeleteColumn !== null)
        {
            // TODO: a soft-delete table's removal becomes the UPDATE that
            // retires the row, and leaves its parts — lands with the
            // repository features. Until then it is refused rather than
            // planned as a DELETE.
            throw new Error("Removing an object of a table that declares softDeletes is not implemented yet.");
        }

        for (const ownedPart of binding.ownedParts)
        {
            this.planPartRowsRemoval(
                ownedPart,
                {
                    partTable: ownedPart.part.table,
                    viaPropertyName: ownedPart.viaPropertyName,
                    owners: { kind: "key-values", keyValues: [CommitPlanner.ownerKeyCell(trackedEntry.record.key.cells, ownedPart)] },
                },
                [trackedEntry],
                persistedObject,
                owner,
                work
            );
        }

        work.writes.push({ operation: "delete", stagedObject: persistedObject, binding: binding, entry: trackedEntry });
    }

    /**
     * The DELETE of one part table's selected rows, after its own parts'.
     * `ownerEntries` are the tracked owners at this level, whose loaded
     * parts leave the unit of work with the rows.
     */
    private planPartRowsRemoval(
        ownedPart: OwnedPartBinding,
        selection: PartRowSelection,
        ownerEntries: readonly TrackedObjectEntry[],
        removedObject: object,
        owner: UnitOfWorkState,
        work: PlanningWork
    ): void
    {
        const removedEntries = ownerEntries.flatMap((ownerEntry) =>
            (ownerEntry.record.ownedChildren.get(ownedPart.name) ?? []).flatMap((child) =>
            {
                const childClassification = owner.classify(child, ownedPart.binding);

                return childClassification.persistence === "tracked" ? [childClassification.entry] : [];
            })
        );

        for (const nestedPart of ownedPart.binding.ownedParts)
        {
            this.planPartRowsRemoval(
                nestedPart,
                {
                    partTable: nestedPart.part.table,
                    viaPropertyName: nestedPart.viaPropertyName,
                    owners: { kind: "part-rows", ownerKeyPropertyName: nestedPart.ownerKeyPropertyName, ownerSelection: selection },
                },
                removedEntries,
                removedObject,
                owner,
                work
            );
        }

        work.writes.push({
            operation: "delete-parts",
            stagedObject: removedObject,
            binding: ownedPart.binding,
            selection: selection,
            removedEntries: removedEntries,
        });
    }

    /**
     * Where a new part's via cell comes from: its owner's key, when the
     * owner holds one now, or the owner's INSERT in this commit.
     */
    private static ownerKeyOf(
        ownerObject: object,
        ownerKey: { readonly cells: { readonly [columnPropertyName: string]: DatabaseValue } } | null,
        ownedPart: OwnedPartBinding
    ): OwnerKeySource
    {
        if (ownerKey === null)
        {
            return {
                kind: "inserted-owner",
                link: {
                    owner: ownerObject,
                    viaPropertyName: ownedPart.viaPropertyName,
                    ownerKeyPropertyName: ownedPart.ownerKeyPropertyName,
                },
            };
        }

        return { kind: "known", viaPropertyName: ownedPart.viaPropertyName, value: CommitPlanner.ownerKeyCell(ownerKey.cells, ownedPart) };
    }

    /**
     * The owner's one key cell a part's via column takes. The part's
     * binding checked that via references the owner's one-column key, so
     * the owner's key holds that cell.
     */
    private static ownerKeyCell(
        ownerKeyCells: { readonly [columnPropertyName: string]: DatabaseValue },
        ownedPart: OwnedPartBinding
    ): DatabaseValue
    {
        return ownerKeyCells[ownedPart.ownerKeyPropertyName] as DatabaseValue;
    }

    /**
     * Refuses a part this plan already writes: one part object held twice,
     * by two owners or twice by one.
     */
    private static requirePlannedOnce(child: object, ownedPart: OwnedPartBinding, work: PlanningWork): void
    {
        if (work.plannedParts.has(child))
        {
            throw CommitPlanner.partOwnedElsewhere(child, ownedPart);
        }

        work.plannedParts.add(child);
    }

    /**
     * A part held where it was not loaded — moved to another owner, or to
     * another of its owner's parts — or held twice. A part belongs to one
     * owner: written where it is held, it would be deleted where it was.
     */
    private static partOwnedElsewhere(child: object, ownedPart: OwnedPartBinding): UntrackedRowError
    {
        return new UntrackedRowError(
            "part-owned-elsewhere",
            PersistedSubject.tableNameOf(ownedPart.binding.table),
            PersistedSubject.entityNameOf(child, ownedPart.binding.mapping)
        );
    }

    /**
     * The values with every cell holding a value: `undefined` is never
     * one, so a write planned with it is refused here, before any SQL,
     * as the query builder would refuse the statement.
     */
    private static requireDefinedValues(
        persistedObject: object,
        binding: PersistenceBinding,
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
                    PersistedSubject.tableNameOf(binding.table),
                    PersistedSubject.entityNameOf(persistedObject, binding.mapping)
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
        persistedObject: object,
        binding: PersistenceBinding,
        columnPropertyName: string,
        columnKind: ImmutableColumnKind
    ): ImmutableColumnChangedError
    {
        return new ImmutableColumnChangedError(
            PersistedSubject.tableNameOf(binding.table),
            PersistedSubject.entityNameOf(persistedObject, binding.mapping),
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
