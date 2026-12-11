import type { ColumnFamily } from "#voltis/modules/Database/Schema/Types/ColumnFamily";
import type { ColumnReference } from "#voltis/modules/Database/Query/Expressions/Types/ColumnReference";
import type { NamedQuery } from "#voltis/modules/Database/Query/Builders/NamedQuery";
import type { SourceFamilies } from "#voltis/modules/Database/Query/Builders/Types/QueryState";

/**
 * The declaration state a named query's column carries: the cell's type,
 * nullable when the cell admits `null`, no default, not primary, not
 * generated.
 */
export type StateOfCell<Cell> = {
    readonly type: NonNullable<Cell>;
    readonly nullable: null extends Cell ? true : false;
    readonly hasDefault: false;
    readonly primary: false;
    readonly generated: false;
};

type FamilyAt<Families extends SourceFamilies, Name extends string> =
    Name extends keyof Families
        ? (Families[Name] extends ColumnFamily ? Families[Name] : "opaque")
        : "opaque";

/**
 * One typed column reference per output key of a named query — the
 * lens over the runtime column objects `NamedQuery` builds.
 */
export type NamedQueryColumns<Alias extends string, Row extends object, Families extends SourceFamilies> = {
    readonly [Name in keyof Row & string]: ColumnReference<Alias, Name, StateOfCell<Row[Name]>, FamilyAt<Families, Name>, string>;
};

/**
 * What `as()` and `recursive()` return, as userland sees it: the named
 * query's `$` metadata plus one typed column per output key.
 */
export type NamedQueryTable<Alias extends string, Row extends object, Families extends SourceFamilies, Free extends string> =
    & NamedQuery<Alias, Row, Families, Free>
    & NamedQueryColumns<Alias, Row, Families>;
