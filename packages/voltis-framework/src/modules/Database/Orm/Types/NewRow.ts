import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { HandedOutCell } from "@voltis/modules/Database/Orm/Types/HandedOutCell";
import type { PrimaryKeyNames } from "@voltis/modules/Database/Orm/Types/PrimaryKeyNames";

/** Whether a union has more than one member. */
type IsUnion<Members, Whole = Members> = Members extends unknown ? ([Whole] extends [Members] ? false : true) : never;

/**
 * The property name of the table's primary key when that key is one
 * uuid column the database defaults — flagged with `.primaryKey()` or
 * named by the table's `primaryKey` option — and otherwise `never`:
 * `make()` fills no other key, a composite one of such columns
 * included. It is `never` too for a table type that shows no key,
 * such as one typed by a hand-written `TableReference<…>` annotation
 * over a key the option names, which drops the option's mark: `make()`
 * reads the declaration and still fills that key, but the type cannot
 * name it.
 */
type DefaultedUuidKeyName<TableType extends AnyTable> =
    true extends IsUnion<PrimaryKeyNames<TableType>>
        ? never
        : {
            [Name in PrimaryKeyNames<TableType> & keyof TableType["$definitions"]]:
                TableType["$definitions"][Name]["$state"] extends { readonly hasDefault: true; readonly generated: false }
                    ? TableType["$definitions"][Name]["$sqlType"] extends "uuid" ? Name : never
                    : never;
        }[PrimaryKeyNames<TableType> & keyof TableType["$definitions"]];

/** The key `make()` fills in: a defaulted uuid key the values left out. */
type FilledUuidKey<TableType extends AnyTable, Values extends object> =
    [Exclude<DefaultedUuidKeyName<TableType>, keyof Values>] extends [never]
        ? unknown
        : { [Name in Exclude<DefaultedUuidKeyName<TableType>, keyof Values> & string]: string };

/**
 * What a table repository's `make()` returns: the values given,
 * writable, with a bytes cell read-only, since inside a request it is
 * read as a copy, plus a UUIDv7 key `make()` generates when the table's
 * primary key is one uuid column with a default — flagged with
 * `.primaryKey()` or named by the `primaryKey` option — and the values
 * left it out, wherever the table's type shows that key: a table typed
 * by a hand-written `TableReference<…>` annotation has lost the
 * option's mark, so a key the option names is absent from this type,
 * though `make()` fills it. Every other column left to the database —
 * a generated key, a column with a default, a composite key's
 * defaulted columns among them — is absent until the commit that
 * inserts the row; `persisted(row)` then hands it back typed as the
 * full row.
 */
export type NewRow<TableType extends AnyTable, Values extends object> =
    & { -readonly [ColumnPropertyName in keyof Values]: HandedOutCell<Values[ColumnPropertyName]> }
    & FilledUuidKey<TableType, Values>;
