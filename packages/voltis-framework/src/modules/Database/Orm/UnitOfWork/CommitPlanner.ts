import { CommitSpansConnectionsError } from "@voltis/modules/Database/Errors/CommitSpansConnectionsError";
import { ImmutableColumnChangedError } from "@voltis/modules/Database/Errors/ImmutableColumnChangedError";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { UntrackedRowError } from "@voltis/modules/Database/Errors/UntrackedRowError";
import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";
import { VersionCounter } from "@voltis/modules/Database/Orm/Internal/VersionCounter";
import { PartMembership } from "@voltis/modules/Database/Orm/Parts/PartMembership";
import type { CommitPlan } from "@voltis/modules/Database/Orm/Types/CommitPlan";
import type { ManagedColumns } from "@voltis/modules/Database/Orm/Types/ManagedColumns";
import type { OwnedPartBinding } from "@voltis/modules/Database/Orm/Types/OwnedPartBinding";
import type { OwnedPartsRefresh } from "@voltis/modules/Database/Orm/Types/OwnedPartsRefresh";
import type { ParentLink } from "@voltis/modules/Database/Orm/Types/ParentLink";
import type { PartRowSelection } from "@voltis/modules/Database/Orm/Types/PartRowSelection";
import type { PersistenceBinding } from "@voltis/modules/Database/Orm/Types/PersistenceBinding";
import type { PlannedWrite } from "@voltis/modules/Database/Orm/Types/PlannedWrite";
import type { StagedEntry } from "@voltis/modules/Database/Orm/Types/StagedEntry";
import type { PersistenceRecord } from "@voltis/modules/Database/Orm/Types/PersistenceRecord";
import type { TrackedObjectEntry } from "@voltis/modules/Database/Orm/Types/TrackedObjectEntry";
import type { UpdateVersioning } from "@voltis/modules/Database/Orm/Types/UpdateVersioning";
import type { WriteShape } from "@voltis/modules/Database/Orm/Types/WriteShape";
import { SnapshotDiff } from "@voltis/modules/Database/Orm/UnitOfWork/SnapshotDiff";
import type { UnitOfWorkState } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkState";
import type { WriteOrder } from "@voltis/modules/Database/Orm/UnitOfWork/WriteOrder";
import { WriteShapeSnapshot } from "@voltis/modules/Database/Orm/UnitOfWork/WriteShapeSnapshot";
import type { TableDefinition } from "@voltis/modules/Database/Schema/TableDefinition";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
import type { ImmutableColumnKind } from "@voltis/modules/Database/Types/ImmutableColumnKind";
import type { Instant } from "@voltis/modules/DateTime/Instant";

/** What planning one commit gathers as it goes. */
type PlanningWork = {
    readonly writes: PlannedWrite[];
    readonly ownedPartsRefreshes: OwnedPartsRefresh[];

    /** Every part this plan writes, so a part held twice is refused. */
    readonly plannedParts: Set<object>;

    /**
     * The tracked objects this plan writes a stored row through, in the
     * order planned, so a row written through two objects is refused.
     */
    readonly writtenRows: TrackedObjectEntry[];

    /** The one time this commit stamps, read from the framework clock. */
    readonly now: Instant;
};

/** What a tracked object's UPDATE writes beside its changed columns. */
type UpdateIntent = {
    /** Whether the object is restored: its retirement cleared. */
    readonly restores: boolean;

    /** Whether its parts changed, which an aggregate's root records. */
    readonly partsChanged: boolean;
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
 * and a changed key or generated column refused; a stored row written
 * through two of the commit's objects is refused; the writes are
 * ordered, and the one connection they go through found.
 *
 * An aggregate's parts are planned with it, by membership: a part the
 * owner holds that the unit of work does not track is inserted, its via
 * column filled with the owner's key; a tracked one is compared with its
 * snapshot; one the owner held when loaded but holds no longer is
 * removed — retired on a part table with the `softDeletes` option,
 * deleted on any other; and deleting an owner deletes its parts first,
 * by their via column. The same runs at every level of nested parts.
 *
 * The columns a commit writes itself are planned here too, from one
 * reading of the framework clock: on a table with the `timestamps`
 * option an INSERT stamps the creation and update times, and an UPDATE
 * that changes something the update time — a column the object sets
 * itself keeps its value; a versioned table's UPDATE moves the version
 * on, requiring the version loaded for a save or a restore, and its
 * INSERT leaves the version to the column's default; removing an
 * object of a table with the `softDeletes` option retires it, leaving
 * its parts, and restoring it clears its retirement. An aggregate whose
 * parts changed records it on its root, when the root has a version or
 * timestamps.
 *
 * Every write shape is read here, and what is written is a copy — for
 * an aggregate, its repository's `toRow()` runs now, twice for a
 * tracked object, whose key is checked before its values are compared,
 * so an entity holding another's unassigned database key fails before
 * any SQL — so the plan holds what is written, whatever the object
 * does while the commit runs.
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
     * table's writes go through, and `now` is the time the commit stamps.
     */
    public plan(
        committedEntries: readonly StagedEntry[],
        owner: UnitOfWorkState,
        connectionNameOf: (table: TableDefinition) => string,
        now: Instant
    ): CommitPlan
    {
        const work: PlanningWork = { writes: [], ownedPartsRefreshes: [], plannedParts: new Set(), writtenRows: [], now: now };

        for (const entry of committedEntries)
        {
            this.planEntry(entry, owner, work);
        }

        CommitPlanner.requireOneObjectPerRow(work.writtenRows);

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
     * of its changed columns — none when nothing changed — or its
     * restore, its retirement, or its DELETE, each with its parts' writes.
     */
    private planEntry(entry: StagedEntry, owner: UnitOfWorkState, work: PlanningWork): void
    {
        const classification = owner.classify(entry.stagedObject, entry.binding);

        if (classification.persistence === "new")
        {
            // Removing or restoring a new object leaves its staged insert
            // as it was, or takes it back, so a new object is staged to be
            // saved; one whose record went after it was staged to be
            // removed or restored has nothing stored to remove or restore.
            if (entry.operation === "save")
            {
                this.planNewObject(entry.stagedObject, entry.binding, { kind: "no-owner" }, owner, work);
            }

            return;
        }

        switch (entry.operation)
        {
            case "save":
                this.planTrackedObject(entry.stagedObject, entry.binding, classification.entry, owner, work, false);
                return;
            case "restore":
                this.planTrackedObject(entry.stagedObject, entry.binding, classification.entry, owner, work, true);
                return;
            case "remove":
                this.planRemoval(entry.stagedObject, entry.binding, classification.entry, owner, work);
                return;
            case "hard-delete":
                this.planDeletion(entry.stagedObject, entry.binding, classification.entry, owner, work);
                return;
        }
    }

    /**
     * A new object's INSERT, then its parts'. A part of a new owner is new
     * too: the owner owned nothing before, so a tracked object it holds
     * belongs to another owner. A new object holding a value in its
     * table's version column is refused with `ImmutableColumnChangedError`
     * before any SQL, whatever the value, null included: the column's
     * default gives a new row its version, and only commits move it on.
     */
    private planNewObject(
        persistedObject: object,
        binding: PersistenceBinding,
        ownerKey: OwnerKeySource,
        owner: UnitOfWorkState,
        work: PlanningWork
    ): void
    {
        binding.requireInsertable(persistedObject);

        const writeShape = WriteShapeSnapshot.capture(binding.readWriteShape(persistedObject));
        const versionPropertyName = binding.managedColumns.version?.columnPropertyName ?? null;

        if (versionPropertyName !== null && Object.hasOwn(writeShape, versionPropertyName))
        {
            throw new ImmutableColumnChangedError(
                PersistedSubject.tableNameOf(binding.table),
                PersistedSubject.entityNameOf(persistedObject, binding.mapping),
                versionPropertyName,
                "version",
                true
            );
        }

        const values = {
            ...writeShape,
            ...CommitPlanner.insertStampsFor(binding.managedColumns, writeShape, work.now),
            ...(ownerKey.kind === "known" ? { [ownerKey.viaPropertyName]: ownerKey.value } : {}),
        };
        const heldKey = binding.readKey(persistedObject);
        const ownedChildren = PartMembership.childrenOf(binding, persistedObject);

        CommitPlanner.addWrite(work, {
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
     * A tracked object's parts' writes by membership, then its own UPDATE:
     * a part it holds now that the unit of work does not track is
     * inserted, a tracked one is planned the same way, and one it held
     * when loaded but holds no longer is removed. A tracked part it did
     * not hold when loaded belongs to another owner, or to another of its
     * parts. `restores` clears the object's retirement as it is saved.
     *
     * Writing a part writes through the object that owns it, so an owner
     * whose parts the plan writes counts as writing its own row even when
     * that row has nothing to write: another object for the row, written
     * in the same commit, could otherwise delete the parts written here.
     */
    private planTrackedObject(
        persistedObject: object,
        binding: PersistenceBinding,
        trackedEntry: TrackedObjectEntry,
        owner: UnitOfWorkState,
        work: PlanningWork,
        restores: boolean
    ): void
    {
        const writesBeforeParts = work.writes.length;

        if (binding.ownedParts.length > 0)
        {
            this.planOwnedParts(persistedObject, binding, trackedEntry, owner, work);
        }

        const partsChanged = work.writes.length > writesBeforeParts;
        const ownWrites = this.planUpdate(persistedObject, binding, trackedEntry, work.now, {
            restores: restores,
            partsChanged: partsChanged,
        });

        if (partsChanged && ownWrites.length === 0)
        {
            work.writtenRows.push(trackedEntry);
        }

        for (const ownWrite of ownWrites)
        {
            CommitPlanner.addWrite(work, ownWrite);
        }
    }

    /** The writes of the parts a tracked owner holds now, against those it owned. */
    private planOwnedParts(
        persistedObject: object,
        binding: PersistenceBinding,
        trackedEntry: TrackedObjectEntry,
        owner: UnitOfWorkState,
        work: PlanningWork
    ): void
    {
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
                    this.planTrackedObject(child, ownedPart.binding, childClassification.entry, owner, work, false);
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
     * snapshot, with what the commit writes itself — a restore's cleared
     * retirement, the stamped update time, the moved version — or no
     * write when nothing changed. An owner whose parts changed is written
     * too, when the commit has its version or update time to record.
     * Refuses a key column that no longer holds the key the object was
     * loaded with, and a changed generated or version column, since none
     * of those changes could ever be written: the UPDATE finds its row by
     * the key recorded at load, the database computes a generated column,
     * and only commits move the version.
     */
    private planUpdate(
        persistedObject: object,
        binding: PersistenceBinding,
        trackedEntry: TrackedObjectEntry,
        now: Instant,
        intent: UpdateIntent
    ): readonly PlannedWrite[]
    {
        const record = trackedEntry.record;
        const managedColumns = binding.managedColumns;
        const [changedKeyColumn] = binding.changedKeyColumns(persistedObject, record.key);

        if (changedKeyColumn !== undefined)
        {
            throw CommitPlanner.immutableColumnChanged(persistedObject, binding, changedKeyColumn, "primary-key");
        }

        const writeShape = WriteShapeSnapshot.capture(binding.readWriteShape(persistedObject));
        const generatedPropertyNames = this.generatedColumnsOf(binding.table);
        const changedValues: Record<string, DatabaseValue | undefined> = {};

        for (const columnPropertyName of SnapshotDiff.changedColumns(writeShape, record.snapshot, managedColumns))
        {
            // The key was compared above, cell by cell against the record.
            if (binding.table.primaryKey.includes(columnPropertyName))
            {
                continue;
            }

            if (generatedPropertyNames.has(columnPropertyName))
            {
                throw CommitPlanner.immutableColumnChanged(persistedObject, binding, columnPropertyName, "generated");
            }

            if (columnPropertyName === managedColumns.version?.columnPropertyName)
            {
                throw CommitPlanner.immutableColumnChanged(persistedObject, binding, columnPropertyName, "version");
            }

            changedValues[columnPropertyName] = writeShape[columnPropertyName];
        }

        const managedValues: Record<string, DatabaseValue> = {};

        if (intent.restores && record.isRetired && managedColumns.softDelete !== null)
        {
            managedValues[managedColumns.softDelete] = null;
        }

        const changesAnything = Object.keys(changedValues).length > 0 || Object.keys(managedValues).length > 0;

        if (changesAnything === false && intent.partsChanged === false)
        {
            return [];
        }

        if (managedColumns.updatedAt !== null && Object.hasOwn(changedValues, managedColumns.updatedAt) === false)
        {
            managedValues[managedColumns.updatedAt] = now;
        }

        const versioning = CommitPlanner.versioningOf(persistedObject, binding, record, true);

        // Parts alone changed, and the owner records neither a version
        // nor an update time: its own row has nothing to write.
        if (changesAnything === false && versioning === null && Object.keys(managedValues).length === 0)
        {
            return [];
        }

        return [{
            operation: "update",
            stagedObject: persistedObject,
            binding: binding,
            entry: trackedEntry,
            changedValues: CommitPlanner.requireDefinedValues(persistedObject, binding, changedValues, "update"),
            managedValues: managedValues,
            versioning: versioning,
            writeShape: writeShape,
            isRetirement: false,
        }];
    }

    /**
     * A tracked object's removal: its retirement on a table with the
     * `softDeletes` option, which leaves its parts as they are, so a
     * restore brings it back whole; its DELETE, after its parts', on any
     * other.
     */
    private planRemoval(
        persistedObject: object,
        binding: PersistenceBinding,
        trackedEntry: TrackedObjectEntry,
        owner: UnitOfWorkState,
        work: PlanningWork
    ): void
    {
        const softDeletePropertyName = binding.managedColumns.softDelete;

        if (softDeletePropertyName !== null)
        {
            this.planRetirement(persistedObject, binding, trackedEntry, softDeletePropertyName, work);

            return;
        }

        this.planDeletion(persistedObject, binding, trackedEntry, owner, work);
    }

    /**
     * The UPDATE that retires a tracked object's row: its soft-delete
     * column set to the commit's time, with the update time stamped and
     * the version moved on, unchecked — a removal takes whatever is
     * there. None of the object's own changes is written, so its snapshot
     * stays the one it was loaded with, apart from what the UPDATE sets.
     * It retires only a live row: an object this request holds as retired
     * plans nothing, a row another request retired since the load keeps
     * the time it was retired at, and a row retired or deleted since is no
     * failure — the object is then held as retired.
     */
    private planRetirement(
        persistedObject: object,
        binding: PersistenceBinding,
        trackedEntry: TrackedObjectEntry,
        softDeletePropertyName: string,
        work: PlanningWork
    ): void
    {
        const record = trackedEntry.record;

        if (record.isRetired)
        {
            return;
        }

        const updatedAtPropertyName = binding.managedColumns.updatedAt;
        const managedValues: Record<string, DatabaseValue> = { [softDeletePropertyName]: work.now };

        if (updatedAtPropertyName !== null)
        {
            managedValues[updatedAtPropertyName] = work.now;
        }

        CommitPlanner.addWrite(work, {
            operation: "update",
            stagedObject: persistedObject,
            binding: binding,
            entry: trackedEntry,
            changedValues: {},
            managedValues: managedValues,
            versioning: CommitPlanner.versioningOf(persistedObject, binding, record, false),
            writeShape: record.snapshot,
            isRetirement: true,
        });
    }

    /**
     * A tracked object's DELETE, after its parts': every row of each part
     * table whose via column holds the object's key — rows added since
     * it was loaded included — the deepest parts first.
     */
    private planDeletion(
        persistedObject: object,
        binding: PersistenceBinding,
        trackedEntry: TrackedObjectEntry,
        owner: UnitOfWorkState,
        work: PlanningWork
    ): void
    {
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

        CommitPlanner.addWrite(work, { operation: "delete", stagedObject: persistedObject, binding: binding, entry: trackedEntry });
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

        CommitPlanner.addWrite(work, {
            operation: "delete-parts",
            stagedObject: removedObject,
            binding: ownedPart.binding,
            selection: selection,
            removedEntries: removedEntries,
        });
    }

    /**
     * The times an INSERT stamps: the creation and update times of a
     * table with the `timestamps` option, apart from one the object sets
     * itself — a row imported with its own creation time keeps it.
     */
    private static insertStampsFor(managedColumns: ManagedColumns, writeShape: WriteShape, now: Instant): WriteShape
    {
        const stamps: Record<string, DatabaseValue> = {};

        for (const stampedPropertyName of [managedColumns.createdAt, managedColumns.updatedAt])
        {
            if (stampedPropertyName !== null && Object.hasOwn(writeShape, stampedPropertyName) === false)
            {
                stamps[stampedPropertyName] = now;
            }
        }

        return stamps;
    }

    /**
     * How an UPDATE moves a versioned table's version column, or
     * `null` when it has none: from the version the object's snapshot
     * holds, required in the `WHERE` when `isChecked`, to the next one.
     * A snapshot whose version holds no integer is refused with
     * `RepositoryDefinitionError`, before any SQL.
     */
    private static versioningOf(
        persistedObject: object,
        binding: PersistenceBinding,
        record: PersistenceRecord,
        isChecked: boolean
    ): UpdateVersioning | null
    {
        const version = binding.managedColumns.version;

        if (version === null)
        {
            return null;
        }

        const loadedVersion = record.snapshot[version.columnPropertyName] ?? null;

        return {
            columnPropertyName: version.columnPropertyName,
            loadedVersion: loadedVersion,
            nextVersion: VersionCounter.nextAfter(VersionCounter.requireVersion(
                loadedVersion,
                version,
                PersistedSubject.describe(
                    PersistedSubject.tableNameOf(binding.table),
                    PersistedSubject.entityNameOf(persistedObject, binding.mapping)
                )
            )),
            isChecked: isChecked,
        };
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
     * Refuses a stored row that this plan writes through two objects,
     * with `UntrackedRowError` (`row-written-twice`), naming the object
     * planned second. A request can hold two objects for one row — the
     * row read again after `chunk()` released it or `clear()` dropped
     * the identity map, say, or read through two repositories that each
     * keep their own objects, such as a table repository and an
     * aggregate repository — and written in one commit, the two
     * objects' writes can undo each other, or fail against the version
     * one of them moved on.
     *
     * A row is its table and its recorded key, compared in the form the
     * server stores it (`storedFormOfKey()`), as the commit matches the
     * keys an INSERT returns. A row is written through an object when the
     * plan holds its UPDATE — a save, a restore or a retirement — or its
     * DELETE, or writes a part the object owns; and a removed owner's part
     * DELETE writes the rows of the tracked parts its record holds. An
     * INSERT names no stored row, and an object staged with nothing to
     * write plans no write, so neither counts.
     *
     * A part DELETE takes every row whose via column holds a removed
     * owner's key, but counts only the parts its owners' records hold.
     * A row added since an owner was loaded is caught when another object
     * of the owner writes it, since that object then writes the owner's
     * row too; written through an object outside the aggregate — a table
     * repository's row, say — it is not refused, and the DELETE takes the
     * write with it.
     */
    private static requireOneObjectPerRow(writtenRows: readonly TrackedObjectEntry[]): void
    {
        const writtenKeysByTable = new Map<TableDefinition, Set<string>>();

        for (const writtenEntry of writtenRows)
        {
            const binding = writtenEntry.record.binding;
            const storedKey = binding.storedFormOfKey(writtenEntry.record.key);
            let writtenKeys = writtenKeysByTable.get(binding.table);

            if (writtenKeys === undefined)
            {
                writtenKeys = new Set();
                writtenKeysByTable.set(binding.table, writtenKeys);
            }

            if (writtenKeys.has(storedKey))
            {
                throw new UntrackedRowError(
                    "row-written-twice",
                    PersistedSubject.tableNameOf(binding.table),
                    PersistedSubject.entityNameOf(writtenEntry.trackedObject, binding.mapping)
                );
            }

            writtenKeys.add(storedKey);
        }
    }

    /** Adds a write to the plan, and the stored rows it writes to those the plan writes. */
    private static addWrite(work: PlanningWork, write: PlannedWrite): void
    {
        work.writes.push(write);
        work.writtenRows.push(...CommitPlanner.storedRowsWrittenBy(write));
    }

    /**
     * The tracked objects whose stored rows a write changes: the object
     * an UPDATE or a DELETE names, and the tracked parts a removed
     * owner's part DELETE takes that its record holds. An INSERT changes
     * no stored row.
     */
    private static storedRowsWrittenBy(write: PlannedWrite): readonly TrackedObjectEntry[]
    {
        switch (write.operation)
        {
            case "insert":
                return [];
            case "update":
            case "delete":
                return [write.entry];
            case "delete-parts":
                return write.removedEntries;
        }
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
            columnKind,
            false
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
