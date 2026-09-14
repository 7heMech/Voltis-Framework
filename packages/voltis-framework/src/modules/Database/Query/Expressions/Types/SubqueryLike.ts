import type { SelectStatementNode, SetOperationNode } from "@voltis/modules/Database/Query/Ast/StatementNode";

/** A select in a subquery position (`exists`, `notExists`): its free references and its statement. */
export type SubqueryLike<Free extends string> = {
    readonly $free: Free;

    /** The runtime twin of `$free`. */
    readonly freeAliases: readonly string[];
    toSelectNode(): SelectStatementNode | SetOperationNode;
};
