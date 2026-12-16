import type { ColumnState } from "#voltis/modules/Database/Schema/Types/ColumnState";

/**
 * A column a relation names: the alias of the table it belongs to, its
 * property name, and its declared state, whose `nullable` decides
 * whether a `belongsTo()` over it can come back `null`.
 */
export type RelationColumn = {
    readonly $table: string;
    readonly $column: string;
    readonly $state: ColumnState;
};
