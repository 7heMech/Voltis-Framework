import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { HandedOutCell } from "@voltis/modules/Database/Orm/Types/HandedOutCell";

/**
 * The property name of a one-column uuid primary key the database
 * defaults, or `never`.
 */
type DefaultedUuidKeyName<TableType extends AnyTable> = {
    [Name in keyof TableType["$definitions"]]:
        TableType["$definitions"][Name]["$state"] extends { readonly primary: true; readonly hasDefault: true; readonly generated: false }
            ? TableType["$definitions"][Name]["$sqlType"] extends "uuid" ? Name : never
            : never;
}[keyof TableType["$definitions"]];

/** The key `make()` fills in: a defaulted uuid key the values left out. */
type FilledUuidKey<TableType extends AnyTable, Values extends object> =
    [Exclude<DefaultedUuidKeyName<TableType>, keyof Values>] extends [never]
        ? unknown
        : { [Name in Exclude<DefaultedUuidKeyName<TableType>, keyof Values> & string]: string };

/**
 * What a table repository's `make()` returns: the values given,
 * writable, with a bytes cell read-only, since inside a request it is
 * read as a copy, plus a UUIDv7 key `make()` generates when the table's
 * defaulted uuid primary key was left out. Every other column the
 * database fills — a generated key, defaults — is absent until the
 * commit that inserts the row; `persisted(row)` then hands it back
 * typed as the full row.
 */
export type NewRow<TableType extends AnyTable, Values extends object> =
    & { -readonly [ColumnPropertyName in keyof Values]: HandedOutCell<Values[ColumnPropertyName]> }
    & FilledUuidKey<TableType, Values>;
