/**
 * A unique key a table declares: its constraint or index name, its
 * columns by property name, and whether it is a partial unique index —
 * one with a `WHERE` predicate, which keeps only some rows unique.
 */
export type DeclaredUniqueKey = {
    readonly name: string;
    readonly columnPropertyNames: readonly string[];
    readonly isPartial: boolean;
};
