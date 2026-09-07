import type { CellType } from "@voltis/modules/Database/Schema/Types/CellType";
import type { ColumnDefinitions } from "@voltis/modules/Database/Schema/Types/ColumnDefinitions";
import type { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import type { ColumnState } from "@voltis/modules/Database/Schema/Types/ColumnState";
import type { IsNullableSource } from "@voltis/modules/Database/Query/Builders/Types/QueryResult";
import type { QuerySource } from "@voltis/modules/Database/Query/Builders/Types/QueryState";
import type { TableColumns } from "@voltis/modules/Database/Schema/Types/TableColumns";

/** A table reference or a column set inside `select()` stands for each of its columns — expanded in place, everything else kept. */
export type ExpandTables<Items extends readonly unknown[]> = {
    [Index in keyof Items]: Items[Index] extends { readonly $alias: infer Alias extends string; readonly $definitions: infer Definitions extends ColumnDefinitions }
        ? TableColumns<Alias, Definitions>[keyof Definitions & string]
        : Items[Index];
};

/** The output key one item lands under: a column's property name, otherwise its alias or default key. */
export type SelectKey<Item> =
    Item extends { readonly $column: infer Name extends string }
        ? Name
        : Item extends { readonly $as: infer Alias extends string }
            ? Alias
            : never;

/**
 * The value type one item contributes: a column's cell type, widened
 * by `| null` when its source is nullable in this query; an aliased or
 * free-function expression's declared type, widened when any source it
 * references is nullable — unless it carries the never-null marker.
 */
export type SelectType<Sources extends readonly QuerySource[], Item> =
    Item extends { readonly $table: infer Alias extends string; readonly $state: infer State extends ColumnState }
        ? CellType<State> | (IsNullableSource<Sources, Alias> extends true ? null : never)
        : Item extends { readonly $as: string; readonly $type: infer Type; readonly $neverNull: true }
            ? Type
            : Item extends { readonly $as: string; readonly $type: infer Type; readonly $refs: infer Refs extends string }
                ? Type | (true extends IsNullableSource<Sources, Refs> ? null : never)
                : never;

/** The family one item carries — opaque when it states none. */
export type SelectFamily<Item> = Item extends { readonly $family: infer Family extends ColumnFamily } ? Family : "opaque";

export type SelectCell<Sources extends readonly QuerySource[], Item> = {
    readonly type: SelectType<Sources, Item>;
    readonly family: SelectFamily<Item>;
};

/** The selection `select(...items)` produces: one cell per output key, tables expanded. */
export type SelectionOf<Sources extends readonly QuerySource[], Items extends readonly unknown[]> = {
    readonly [Item in ExpandTables<Items>[number] as SelectKey<Item>]: SelectCell<Sources, Item>;
};

/** The aliases one item references: a column's table, an expression's references, an expanded table's alias. */
export type RefsOf<Item> =
    Item extends { readonly $table: infer Alias extends string }
        ? Alias
        : Item extends { readonly $refs: infer Refs extends string }
            ? Refs
            : Item extends { readonly $alias: infer Alias extends string }
                ? Alias
                : never;

/** The output keys two or more items share — the ONE recursive type over the select list. */
export type DuplicateSelectKeys<Items extends readonly unknown[]> =
    Items extends readonly [infer Head, ...infer Tail]
        ? (SelectKey<Head> & SelectKey<Tail[number]>) | DuplicateSelectKeys<Tail>
        : never;

/** The same overlap after table expansion, so two expanded tables sharing `id` collide exactly like two columns. */
export type DuplicateExpandedKeys<Items extends readonly unknown[]> = DuplicateSelectKeys<ExpandTables<Items>>;
