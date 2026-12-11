import type { CiphertextMark, CiphertextRefusedMembers } from "#voltis/modules/Database/Query/Expressions/Types/CiphertextMark";
import type { DuplicateExpandedKeys, ExpandTables, SelectKey } from "#voltis/modules/Database/Query/Builders/Types/SelectionOf";
import type { FlatFamiliesOf, FlatRowOf } from "#voltis/modules/Database/Query/Builders/Types/QueryResult";
import type { QueryState } from "#voltis/modules/Database/Query/Builders/Types/QueryState";

/**
 * The `this`-typed guards the select builder's methods carry: each
 * resolves to the builder itself when the call is legal and to
 * `never` when it is not, so the call site fails at the call — a
 * query with an unresolved reference cannot execute, a select with two
 * items on one key cannot be built, a nested shape cannot be named.
 */

type UnionToIntersection<Union> =
    (Union extends unknown ? (member: Union) => void : never) extends (member: infer Intersection) => void
        ? Intersection
        : never;

type IsSingleMember<Union> =
    [Union] extends [never]
        ? false
        : [Union] extends [UnionToIntersection<Union>]
            ? true
            : false;

/** The keys an existing selection already holds — none before `select()`. */
type ExistingSelectKeys<State extends QueryState> =
    State["selection"] extends null ? never : keyof NonNullable<State["selection"]>;

/** Executable only when nothing is free — correlated subqueries resolve in their outer query, never on their own. */
export type ExecutableGuard<State extends QueryState, Self> = [State["free"]] extends [never] ? Self : never;

/** `select()` refuses two items landing on one output key, expanded tables included. */
export type DuplicateKeyGuard<Items extends readonly unknown[], Self> =
    [DuplicateExpandedKeys<Items>] extends [never] ? Self : never;

/** `addSelect()` refuses the same overlap, against the existing selection too. */
export type AddSelectGuard<State extends QueryState, Items extends readonly unknown[], Self> =
    [DuplicateExpandedKeys<Items> | (ExistingSelectKeys<State> & SelectKey<ExpandTables<Items>[number]>)] extends [never]
        ? Self
        : never;

/** `as()` needs a flat row — the nested shape of a joined, unselected query is not one. */
export type FlatRowGuard<State extends QueryState, Self> = [FlatRowOf<State>] extends [never] ? never : Self;

/** `single()` needs exactly one selected column. */
export type SingleColumnGuard<State extends QueryState, Self> =
    IsSingleMember<keyof FlatRowOf<State>> extends true ? Self : never;

/** The one cell type of a single-column query. */
export type SingleCellOf<State extends QueryState> = FlatRowOf<State>[keyof FlatRowOf<State>];

/** The one family of a single-column query — beside the cell type, what `single()` judges ciphertext by. */
export type SingleFamilyOf<State extends QueryState> = FlatFamiliesOf<State>[keyof FlatFamiliesOf<State>];

/** `single()`'s mark when its one column is encrypted: the subquery is then refused wherever ciphertext is — a comparison, an `in()` list. */
export type SingleCiphertextMarkOf<State extends QueryState> = SingleFamilyOf<State> extends "encrypted" ? CiphertextMark & CiphertextRefusedMembers : unknown;

/** A write's `returning` handing back one value per row needs exactly one returned key. */
export type SingleKeyGuard<Row extends object, Self> = IsSingleMember<keyof Row> extends true ? Self : never;

/** The one value type of a single-key row. */
export type SingleValueOf<Row extends object> = Row[keyof Row];

/** A set operation needs two flat rows, the other side's assignable to this side's. */
export type CompatibleRowsGuard<State extends QueryState, Other extends QueryState, Self> =
    [FlatRowOf<State>] extends [never]
        ? never
        : [FlatRowOf<Other>] extends [FlatRowOf<State>]
            ? Self
            : never;
