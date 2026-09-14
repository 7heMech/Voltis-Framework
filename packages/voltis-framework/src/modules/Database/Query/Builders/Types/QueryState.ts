import type { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";

/**
 * One selected cell as the query state records it: the value type the
 * row carries under the key, and the family a column reference over
 * the cell exposes — carried, never inferred from the value type, so
 * a named query's column shows exactly the operators its runtime
 * object has.
 */
export type SelectedCell = {
    readonly type: unknown;
    readonly family: ColumnFamily;
};

/** A flat selection: output key → selected cell. */
export type Selection = {
    readonly [key: string]: SelectedCell;
};

/** One family per column of a source — what a named query over the source keeps for every column's operator surface. */
export type SourceFamilies = {
    readonly [key: string]: ColumnFamily;
};

/** One source of a query: its alias, its row type, its column families, and whether a join made it nullable. */
export type QuerySource = {
    readonly alias: string;
    readonly row: object;
    readonly families: SourceFamilies;
    readonly nullable: boolean;
};

/**
 * The phantom state a select builder carries: its sources in join
 * order, its selection (`null` until `select()` — the flat row of a
 * single source, the nested shape of a joined one), and the aliases
 * its expressions reference that no source provides. A query with
 * anything free cannot execute; a subquery's free set is what it needs
 * from its outer query.
 */
export type QueryState = {
    readonly sources: readonly QuerySource[];
    readonly selection: Selection | null;
    readonly free: string;
};
