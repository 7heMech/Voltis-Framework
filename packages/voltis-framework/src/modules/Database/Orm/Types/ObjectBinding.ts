import type { PersistenceBinding } from "@voltis/modules/Database/Orm/Types/PersistenceBinding";

/**
 * The half of a `PersistenceBinding` that differs between a table
 * repository and an aggregate repository: how the unit of work reads
 * one of the repository's objects (its write shape and its key), which
 * new objects it refuses to insert, how an inserted or updated object
 * takes what its write stored, and which parts an object owns. The
 * repository core adds the half every repository shares: the table,
 * the mapping, the key conditions, duplicate translation and the
 * columns a commit writes itself.
 */
export type ObjectBinding = Pick<
    PersistenceBinding,
    "readWriteShape" | "readKey" | "changedKeyColumns" | "requireInsertable" | "applyInsertedRow" | "applyUpdatedRow" | "ownedParts"
>;
