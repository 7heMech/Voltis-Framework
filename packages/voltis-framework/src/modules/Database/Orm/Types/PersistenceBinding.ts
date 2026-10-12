import type { TableDefinition } from "@voltis/modules/Database/Schema/TableDefinition";
import type { PersistenceMapping } from "@voltis/modules/Database/Orm/Types/PersistenceMapping";
import type { WriteShape } from "@voltis/modules/Database/Orm/Types/WriteShape";

/**
 * Which table, and as what, the unit of work writes an object to — what
 * a repository passes with every object it stages, removes or tracks.
 * Two bindings name the same place when their mapping and table are the
 * same; the reader plays no part in that.
 */
export type PersistenceBinding = {
    readonly mapping: PersistenceMapping;
    readonly table: TableDefinition;

    /**
     * Reads an object's current write shape: a row's writable declared
     * columns, or an aggregate root through its repository's `toRow()`.
     */
    readonly readWriteShape: (persistedObject: object) => WriteShape;
};
