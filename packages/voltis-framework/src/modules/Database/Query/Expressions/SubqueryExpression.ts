import { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import type { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import type { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import type { SelectStatementNode, SetOperationNode } from "@voltis/modules/Database/Query/Ast/StatementNode";

/**
 * A single-column select in expression position — a scalar select item
 * or a comparison operand. Its references are the aliases the
 * subquery leaves for the outer query to resolve.
 */
export class SubqueryExpression<Type, Refs extends string> extends Expression<Type, Refs>
{
    public constructor(
        statement: SelectStatementNode | SetOperationNode,
        freeAliases: readonly string[],
        cell: { readonly family: ColumnFamily; readonly decode: DeclaredDecode }
    )
    {
        super({
            node: { kind: "subquery", statement },
            referencedAliases: freeAliases,
            family: cell.family,
            decode: cell.decode,
            isNeverNull: false,
            defaultKey: null,
        });
    }
}
