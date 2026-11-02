import type { SelectStatementNode, SetOperationNode } from "@voltis/modules/Database/Query/Ast/StatementNode";
import type { SoftDeleteScope } from "@voltis/modules/Database/Query/Builders/Internal/SoftDeleteScope";
import type { SelectedItem } from "@voltis/modules/Database/Query/Builders/Types/SelectedItem";
import type { SourceLike } from "@voltis/modules/Database/Query/Builders/Types/SourceLike";

/**
 * The runtime state one select builder holds: its statement node, the
 * sources in join order (what a `null` projection expands to and a
 * named query derives its columns from), the select list when one was
 * given, and every alias any of its expressions referenced — the free
 * set is that list minus what the sources and CTEs provide.
 */
export type SelectShape = {
    readonly node: SelectStatementNode | SetOperationNode;
    readonly sources: readonly SourceLike[];
    readonly selectedItems: readonly SelectedItem[] | null;
    readonly referencedAliases: readonly string[];

    /** Which retired rows of soft-delete sources the statement reads. */
    readonly softDeleteScope: SoftDeleteScope;
};
