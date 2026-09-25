import type { CheckConstraintDefinition } from "@voltis/modules/Database/Schema/Constraints/CheckConstraintDefinition";
import type { ForeignKeyDefinition } from "@voltis/modules/Database/Schema/Constraints/ForeignKeyDefinition";
import type { IndexDefinition } from "@voltis/modules/Database/Schema/Constraints/IndexDefinition";
import type { UniqueConstraintDefinition } from "@voltis/modules/Database/Schema/Constraints/UniqueConstraintDefinition";

/**
 * The table-level declarations `table()` takes beside its columns,
 * each a callback receiving the built, typed table reference — so an
 * index over `users.email` is written against the same column object
 * a query would use. Every declaration may only use the table's own
 * columns.
 */
export type TableConstraintCallbacks<Reference> = {
    readonly indexes?: (table: Reference) => readonly IndexDefinition[];
    readonly uniques?: (table: Reference) => readonly UniqueConstraintDefinition[];
    readonly checks?: (table: Reference) => readonly CheckConstraintDefinition[];
    readonly foreignKeys?: (table: Reference) => readonly ForeignKeyDefinition[];
};
