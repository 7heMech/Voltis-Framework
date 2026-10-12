import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { InferRow } from "@voltis/modules/Database/Schema/Types/InferRow";

/** The property names of the columns declared with `.primaryKey()`. */
type FlaggedKeyNames<TableType extends AnyTable> = {
    [Name in keyof TableType["$definitions"]]: TableType["$definitions"][Name]["$state"]["primary"] extends true ? Name : never;
}[keyof TableType["$definitions"]];

/** Whether a union has more than one member. */
type IsUnion<Members, Whole = Members> = Members extends unknown ? ([Whole] extends [Members] ? false : true) : never;

/**
 * What a repository's finders take as a key: the key column's cell type
 * for a one-column primary key, or an object of cells for a composite
 * one (`find({ orderId, lineNo })`). A composite key declared with the
 * table's `primaryKey` setting is not visible to the types, so its key
 * object is checked when the finder runs: it must name every key
 * column and nothing else.
 */
export type RepositoryKey<TableType extends AnyTable> =
    [FlaggedKeyNames<TableType>] extends [never]
        ? { readonly [Name in keyof InferRow<TableType>]?: InferRow<TableType>[Name] }
        : true extends IsUnion<FlaggedKeyNames<TableType>>
            ? { readonly [Name in FlaggedKeyNames<TableType> & keyof InferRow<TableType>]: InferRow<TableType>[Name] }
            : InferRow<TableType>[FlaggedKeyNames<TableType> & keyof InferRow<TableType>];
