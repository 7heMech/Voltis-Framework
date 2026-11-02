import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { DeclaredPrimaryKeyTable } from "@voltis/modules/Database/Schema/Types/DeclaredPrimaryKeyTable";

/** The property names of the columns declared with `.primaryKey()`. */
type FlaggedKeyNames<TableType extends AnyTable> = {
    [Name in keyof TableType["$definitions"]]: TableType["$definitions"][Name]["$state"]["primary"] extends true ? Name : never;
}[keyof TableType["$definitions"]];

/**
 * The property names of a table's primary-key columns, as its type
 * shows them: those the table's `primaryKey` option names, or else
 * those flagged with `.primaryKey()` — a table declares its key one
 * way, never both. `never` for a table type that shows no key: one
 * that declares none, or one that lost its marks to a hand-written
 * `TableReference<…>` annotation and flags no column. The finders' key
 * (`RepositoryKey`) and the key `make()` fills (`NewRow`) both read the
 * key here, so the two cannot name different columns.
 */
export type PrimaryKeyNames<TableType extends AnyTable> =
    TableType extends DeclaredPrimaryKeyTable<infer DeclaredName> ? DeclaredName : FlaggedKeyNames<TableType>;
