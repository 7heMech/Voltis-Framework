import type { BooleanExpression } from "#voltis/modules/Database/Query/Expressions/Expression";
import type { TableDefinition } from "#voltis/modules/Database/Schema/TableDefinition";
import type { AnyTable } from "#voltis/modules/Database/Orm/Types/AnyTable";
import type { DuplicateTranslator } from "#voltis/modules/Database/Orm/Repositories/Internal/DuplicateTranslator";
import type { AppliedStoredValues } from "#voltis/modules/Database/Orm/Types/AppliedStoredValues";
import type { ManagedColumns } from "#voltis/modules/Database/Orm/Types/ManagedColumns";
import type { OwnedPartBinding } from "#voltis/modules/Database/Orm/Types/OwnedPartBinding";
import type { PersistenceMapping } from "#voltis/modules/Database/Orm/Types/PersistenceMapping";
import type { RecordedKey } from "#voltis/modules/Database/Orm/Types/RecordedKey";
import type { WriteShape } from "#voltis/modules/Database/Orm/Types/WriteShape";
import type { DatabaseRow } from "#voltis/modules/Database/Types/DatabaseRow";

/**
 * Which table, and as what, the unit of work writes an object to — what
 * a repository passes with every object it stages, removes or tracks.
 * Two bindings name the same place when their mapping and table are the
 * same; the readers play no part in that.
 */
export type PersistenceBinding = {
    readonly mapping: PersistenceMapping;
    readonly table: TableDefinition;

    /** The table reference the commit's statements are built on. */
    readonly tableReference: AnyTable;

    /**
     * Reads an object's current write shape: a row's writable declared
     * columns, or an aggregate root through its repository's `toRow()`.
     */
    readonly readWriteShape: (persistedObject: object) => WriteShape;

    /**
     * Reads an object's primary key, or `null` when it holds no complete
     * key — a new object whose key the database will generate.
     */
    readonly readKey: (persistedObject: object) => RecordedKey | null;

    /**
     * Reads the primary key off a row the database returned, or `null`
     * when the row lacks a key cell.
     */
    readonly readStoredKey: (storedRow: DatabaseRow) => RecordedKey | null;

    /**
     * A recorded key in the form the server stores it — a uuid
     * lowercased, an integer in plain decimal — which the commit matches
     * the keys an INSERT returns by.
     */
    readonly storedFormOfKey: (key: RecordedKey) => string;

    /**
     * The key columns whose value an object no longer holds as it was
     * loaded — changed or emptied — in key order.
     */
    readonly changedKeyColumns: (persistedObject: object, loadedKey: RecordedKey) => readonly string[];

    /**
     * Whether the database generates the table's key, so an object
     * cannot hold one unless it came from the database.
     */
    readonly keyIsDatabaseGenerated: boolean;

    /** The condition that selects the row with this key. */
    readonly whereKey: (key: RecordedKey) => BooleanExpression<string>;

    /** The condition that selects the rows with any of these keys. */
    readonly whereAnyKey: (keys: readonly RecordedKey[]) => BooleanExpression<string>;

    /**
     * Brings a newly inserted object up to date with the row its INSERT
     * returned — a row takes the key and the columns the database
     * filled, an entity its identity — without undoing a change made to
     * the object after its INSERT was planned, which `plannedWriteShape`,
     * its write shape when planned, tells apart. Returns the undo for a
     * rollback that undoes the INSERT, and the write shape its snapshot
     * records.
     */
    readonly applyInsertedRow: (
        persistedObject: object,
        storedRow: DatabaseRow,
        plannedWriteShape: WriteShape
    ) => AppliedStoredValues;

    /**
     * Brings an updated object up to date with the values its UPDATE
     * wrote beside the object's own changes — the stamped update time,
     * the soft-delete column, the next version — as `applyInsertedRow()`
     * does for an INSERT: a row takes them, apart from a column changed
     * since the UPDATE was planned, and an entity, the source of its own
     * values, takes none. `plannedWriteShape` is the write shape its
     * snapshot is built from. Returns the undo, and the write shape as
     * stored.
     */
    readonly applyUpdatedRow: (
        persistedObject: object,
        writtenManagedValues: WriteShape,
        plannedWriteShape: WriteShape
    ) => AppliedStoredValues;

    /** The columns a commit writes itself for this binding's objects. */
    readonly managedColumns: ManagedColumns;

    /**
     * Refuses, before any SQL, a new object that cannot be inserted as
     * declared — an entity without the identity protocol whose key the
     * database generates, for one. A row always passes.
     */
    readonly requireInsertable: (persistedObject: object) => void;

    /**
     * The parts this binding's objects own, each with its own binding: an
     * aggregate root's or a part's declared parts, and none for a row.
     */
    readonly ownedParts: readonly OwnedPartBinding[];

    /**
     * Decides which error a commit throws when writing one of this
     * binding's objects breaks a unique key.
     */
    readonly duplicates: DuplicateTranslator;
};
