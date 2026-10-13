import type { TableDefinition } from "@voltis/modules/Database/Schema/TableDefinition";
import type { PersistenceMapping } from "@voltis/modules/Database/Orm/Types/PersistenceMapping";
import type { RecordedKey } from "@voltis/modules/Database/Orm/Types/RecordedKey";
import type { WriteShape } from "@voltis/modules/Database/Orm/Types/WriteShape";

/**
 * Which table, and as what, the unit of work writes an object to — what
 * a repository passes with every object it stages, removes or tracks.
 * Two bindings name the same place when their mapping and table are the
 * same; the readers play no part in that.
 */
export type PersistenceBinding = {
    readonly mapping: PersistenceMapping;
    readonly table: TableDefinition;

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
     * The key columns whose value an object no longer holds as it was
     * loaded — changed or emptied — in key order.
     */
    readonly changedKeyColumns: (persistedObject: object, loadedKey: RecordedKey) => readonly string[];

    /**
     * Whether the database generates the table's key, so an object
     * cannot hold one unless it came from the database.
     */
    readonly keyIsDatabaseGenerated: boolean;
};
