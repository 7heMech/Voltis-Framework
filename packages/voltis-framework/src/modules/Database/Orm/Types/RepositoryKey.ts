import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { DeclaredPrimaryKeyTable } from "@voltis/modules/Database/Schema/Types/DeclaredPrimaryKeyTable";
import type { InferRow } from "@voltis/modules/Database/Schema/Types/InferRow";

/** The property names of the columns declared with `.primaryKey()`. */
type FlaggedKeyNames<TableType extends AnyTable> = {
    [Name in keyof TableType["$definitions"]]: TableType["$definitions"][Name]["$state"]["primary"] extends true ? Name : never;
}[keyof TableType["$definitions"]];

/**
 * The property names of the key's columns: those the table's
 * `primaryKey` option names, or else those flagged with `.primaryKey()`
 * — a table declares its key one way, never both.
 */
type KeyNames<TableType extends AnyTable> =
    TableType extends DeclaredPrimaryKeyTable<infer DeclaredName> ? DeclaredName : FlaggedKeyNames<TableType>;

/** Whether a union has more than one member. */
type IsUnion<Members, Whole = Members> = Members extends unknown ? ([Whole] extends [Members] ? false : true) : never;

/**
 * What a repository's finders take as a key: the key column's cell type
 * for a one-column primary key, or an object of cells for a composite
 * one (`find({ orderId, lineNo })`), whether the key is flagged with
 * `.primaryKey()` on its columns or named by the table's `primaryKey`
 * option. A table type that lost its marks to a hand-written
 * `TableReference<…>` annotation, and flags no column, cannot show its
 * key, so its finders take an object of any of its cells, checked when
 * the finder runs: a composite key object must name every key column
 * and nothing else.
 */
export type RepositoryKey<TableType extends AnyTable> =
    [KeyNames<TableType>] extends [never]
        ? { readonly [Name in keyof InferRow<TableType>]?: InferRow<TableType>[Name] }
        : true extends IsUnion<KeyNames<TableType>>
            ? { readonly [Name in KeyNames<TableType> & keyof InferRow<TableType>]: InferRow<TableType>[Name] }
            : InferRow<TableType>[KeyNames<TableType> & keyof InferRow<TableType>];
