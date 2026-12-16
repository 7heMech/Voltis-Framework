import type { QuerySource, QueryState, Selection } from "#voltis/modules/Database/Query/Builders/Types/QueryState";

/** Whether the source under this alias was made nullable by a join. */
export type IsNullableSource<Sources extends readonly QuerySource[], Alias extends string> =
    Extract<Sources[number], { readonly alias: Alias }>["nullable"];

/** The nested shape of a joined query with nothing selected: one key per source alias, `| null` for a nullable source. */
export type NestedRow<Sources extends readonly QuerySource[]> = {
    readonly [Entry in Sources[number] as Entry["alias"]]: Entry["nullable"] extends true ? Entry["row"] | null : Entry["row"];
};

/** The row a selection produces: every key's value type. */
export type RowOfSelection<Cells extends Selection> = {
    readonly [Key in keyof Cells]: Cells[Key]["type"];
};

/** The families a selection carries, key by key. */
export type FamiliesOfSelection<Cells extends Selection> = {
    readonly [Key in keyof Cells]: Cells[Key]["family"];
};

/**
 * What a query returns per row: the selection when there is one; with
 * nothing selected, one source's flat row, or the nested shape of a
 * joined query — one conditional for the single-source flat default
 * and the joined nested default.
 */
export type ResultOf<State extends QueryState> =
    State["selection"] extends null
        ? (State["sources"] extends readonly [infer Only extends QuerySource] ? Only["row"] : NestedRow<State["sources"]>)
        : RowOfSelection<NonNullable<State["selection"]>>;

/** The flat row a query exposes as a subquery source — `never` for the nested shape, which is not a row. */
export type FlatRowOf<State extends QueryState> =
    State["selection"] extends null
        ? (State["sources"] extends readonly [infer Only extends QuerySource] ? Only["row"] : never)
        : RowOfSelection<NonNullable<State["selection"]>>;

/** The families beside `FlatRowOf` — what a named query's columns are built with. */
export type FlatFamiliesOf<State extends QueryState> =
    State["selection"] extends null
        ? (State["sources"] extends readonly [infer Only extends QuerySource] ? Only["families"] : never)
        : FamiliesOfSelection<NonNullable<State["selection"]>>;
