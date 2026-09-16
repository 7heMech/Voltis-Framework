import type { ColumnDefinitions } from "@voltis/modules/Database/Schema/Types/ColumnDefinitions";
import type { QuerySource, SourceFamilies } from "@voltis/modules/Database/Query/Builders/Types/QueryState";
import type { FamiliesOfSelection, RowOfSelection } from "@voltis/modules/Database/Query/Builders/Types/QueryResult";
import type { Selectable } from "@voltis/modules/Database/Query/Expressions/Types/Selectable";
import type { SelectionOf } from "@voltis/modules/Database/Query/Builders/Types/SelectionOf";
import type { SourceLike } from "@voltis/modules/Database/Query/Builders/Types/SourceLike";
import type { TableReference } from "@voltis/modules/Database/Schema/TableReference";
import type { WritableKeys } from "@voltis/modules/Database/Schema/Types/WritableKeys";

/** What a write targets: a declared table, or an alias of one — never a named query. */
export type WriteTarget = TableReference<string, ColumnDefinitions>;

/**
 * One of the target's own columns, by alias and property — what
 * `onConflict()` names, where a generated key is a legitimate target.
 */
export type ColumnOfTarget<Target extends WriteTarget> = {
    readonly $table: Target["$alias"];
    readonly $column: keyof Target["$definitions"] & string;
};

/**
 * One of the target's own columns that a write may set: a generated
 * column has no write key, so `columns()`, `doUpdateFromExcluded()`
 * and the adjustments refuse it here, before the runtime twin does.
 */
export type WritableColumnOfTarget<Target extends WriteTarget> = {
    readonly $table: Target["$alias"];
    readonly $column: WritableKeys<Target["$definitions"]> & string;
};

/** A numeric, writable column of the target — what `increment()` / `decrement()` take. */
export type NumericColumnOfTarget<Target extends WriteTarget> = WritableColumnOfTarget<Target> & {
    readonly $family: "numeric";
};

/** A source entry as a write's `returning` sees it: never nullable — a write hands back the rows it touched. */
export type SourceEntryOf<Source extends SourceLike> = {
    readonly alias: Source["$alias"];
    readonly row: Source["$row"];
    readonly families: Source["$families"];
    readonly nullable: false;
};

/** The aliases a write's expressions may reference: the target and every source joined to it. */
export type ScopeOf<Sources extends readonly QuerySource[]> = Sources[number]["alias"];

/** The row `returning(...items)` produces over the write's sources. */
export type ReturningRowOf<Sources extends readonly QuerySource[], Items extends readonly unknown[]> =
    RowOfSelection<SelectionOf<Sources, Items>>;

/** The families beside `ReturningRowOf` — what a data-modifying CTE's columns are built with; the conditional carries the constraint the compiler cannot see through a key-remapped selection. */
export type ReturningFamiliesOf<Sources extends readonly QuerySource[], Items extends readonly unknown[]> =
    FamiliesOfSelection<SelectionOf<Sources, Items>> extends infer Families extends SourceFamilies ? Families : never;

/** `mergeAction()` as a `returning` item — the one place the marker is admitted. */
export type MergeActionItem = {
    readonly $as: string;
    readonly $type: unknown;
    readonly $refs: never;
    readonly $mergeAction: true;
};

/** What a MERGE's `returning()` accepts: everything a write's does, plus `mergeAction()`. */
export type MergeReturnable<Scope extends string> = Selectable<Scope> | MergeActionItem;
