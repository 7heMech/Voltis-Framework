import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { PrimaryKeyNames } from "@voltis/modules/Database/Orm/Types/PrimaryKeyNames";
import type { InferRow } from "@voltis/modules/Database/Schema/Types/InferRow";

/** Whether a union has more than one member. */
type IsUnion<Members, Whole = Members> = Members extends unknown ? ([Whole] extends [Members] ? false : true) : never;

/**
 * What a repository's finders take as a key: the key column's cell type
 * for a one-column primary key, or an object of cells for a composite
 * one (`find({ orderId, lineNo })`), whether the key is flagged with
 * `.primaryKey()` on its columns or named by the table's `primaryKey`
 * option.
 *
 * A table type that lost its marks to a hand-written `TableReference<…>`
 * annotation, and flags no column, shows neither its key's columns nor
 * how many there are, so its finders take either form: a string, number
 * or bigint cell of one of its columns — the cell an integer, uuid or
 * text key holds — or an object of any of its cells. A column of
 * another kind (a timestamp, bytes, an array, a boolean) adds no cell,
 * and neither does one typed `unknown` or `any`, such as an untyped
 * `json()` document, which would admit any value at all; a key of
 * another kind is found through the table's own type (`typeof` the
 * table). The finder checks the form against the key when it runs,
 * before any SQL: the wrong one is refused with `QueryBuildError` — a
 * plain object for a one-column key, which takes the cell itself, and
 * for a composite one anything but an object naming every key column
 * and nothing else — and a cell is judged against the key column's
 * type, as every key is. Either form may arrive, so code reading a key
 * typed this way, such as a `notFoundError()` override, narrows it
 * first (`typeof key === "object"`).
 *
 * The either-form union is written out in place, not named, so a
 * compile error shows its members rather than a name no app can import.
 */
export type RepositoryKey<TableType extends AnyTable> =
    [PrimaryKeyNames<TableType>] extends [never]
        ?
            | {
                [Name in keyof InferRow<TableType>]: unknown extends InferRow<TableType>[Name]
                    ? never
                    : Extract<InferRow<TableType>[Name], string | number | bigint>;
            }[keyof InferRow<TableType>]
            | { readonly [Name in keyof InferRow<TableType>]?: InferRow<TableType>[Name] }
        : true extends IsUnion<PrimaryKeyNames<TableType>>
            ? { readonly [Name in PrimaryKeyNames<TableType> & keyof InferRow<TableType>]: InferRow<TableType>[Name] }
            : InferRow<TableType>[PrimaryKeyNames<TableType> & keyof InferRow<TableType>];
