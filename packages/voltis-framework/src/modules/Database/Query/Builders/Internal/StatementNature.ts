import { ConnectionSide } from "#voltis/modules/Database/Types/ConnectionSide";
import type { SelectStatementNode, SetOperationNode, StatementNode } from "#voltis/modules/Database/Query/Ast/StatementNode";

/**
 * The routing nature a statement node declares — read from the
 * builder's own IR, never from SQL text. A write kind writes; a select
 * or set operation writes when a member of its `with` clause is a
 * data-modifying query (`with(insertQuery.returning(…)).from(…)` runs
 * the insert wherever the select runs, so a replica cannot be asked),
 * which the walk follows through set-operation sides — `combine()`
 * nests the side carrying the `with` — and into each member's own
 * statement; an explain takes the nature of what it explains.
 *
 * A row lock is deliberately NOT a write nature: the grammar records
 * it on the compiled statement, the connection refuses it outside a
 * transaction, and inside one the transaction's session claims the
 * statement before the router is consulted.
 */
export class StatementNature
{
    public static of(node: StatementNode): ConnectionSide
    {
        switch (node.kind)
        {
            case "select":
            case "set_operation":
                return StatementNature.readsOnly(node) ? ConnectionSide.Read : ConnectionSide.Write;
            case "explain":
                return StatementNature.of(node.statement);
            default:
                return ConnectionSide.Write;
        }
    }

    private static readsOnly(node: SelectStatementNode | SetOperationNode): boolean
    {
        const membersReadOnly = (node.with?.ctes ?? []).every((cte) => StatementNature.of(cte.statement) === ConnectionSide.Read);

        if (membersReadOnly === false)
        {
            return false;
        }

        return node.kind === "select" || (StatementNature.readsOnly(node.left) && StatementNature.readsOnly(node.right));
    }
}
