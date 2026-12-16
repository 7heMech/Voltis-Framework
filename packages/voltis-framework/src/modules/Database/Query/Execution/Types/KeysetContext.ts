import type { QueryBuilderDependencies } from "#voltis/modules/Database/Query/Builders/Types/QueryBuilderDependencies";
import type { SelectStatementNode } from "#voltis/modules/Database/Query/Ast/StatementNode";
import type { SelectedItem } from "#voltis/modules/Database/Query/Builders/Types/SelectedItem";
import type { SourceLike } from "#voltis/modules/Database/Query/Builders/Types/SourceLike";

/**
 * What a keyset walk (`chunk()`, `paginate()`) is built from: the
 * builder's select node — a set operation cannot carry the walk's own
 * `where`, so the builder refuses one before this is built — its
 * sources in join order (the first is the table a walk keys on) and
 * its select list, `null` when nothing was selected and the single
 * source's columns are the row.
 */
export type KeysetContext = {
    readonly dependencies: QueryBuilderDependencies;
    readonly node: SelectStatementNode;
    readonly sources: readonly SourceLike[];
    readonly selectedItems: readonly SelectedItem[] | null;
};
