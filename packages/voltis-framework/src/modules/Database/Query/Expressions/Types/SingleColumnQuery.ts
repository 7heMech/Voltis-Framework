import type { NoCiphertext } from "@voltis/modules/Database/Query/Expressions/Types/CiphertextMark";
import type { SelectStatementNode, SetOperationNode } from "@voltis/modules/Database/Query/Ast/StatementNode";

/**
 * A select with exactly one selected column, as `in(...)` and the
 * comparisons accept it: `$single` is the column's cell type and
 * `$refs` the references the subquery leaves unresolved, which the
 * outer query resolves against its own sources. A query whose one
 * column is encrypted is refused — its rows are tokens no plaintext
 * would ever match.
 */
export type SingleColumnQuery<Type, Refs extends string> = NoCiphertext & {
    readonly $single: Type;
    readonly $refs: Refs;

    /** The runtime twin of `$refs`: the aliases the subquery leaves for its outer query to resolve. */
    readonly freeAliases: readonly string[];
    toSelectNode(): SelectStatementNode | SetOperationNode;
};
