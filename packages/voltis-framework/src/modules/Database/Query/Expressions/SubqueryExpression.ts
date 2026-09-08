import { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import type { ColumnEncryption } from "@voltis/modules/Database/Types/ColumnEncryption";
import type { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import type { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import type { SelectStatementNode, SetOperationNode } from "@voltis/modules/Database/Query/Ast/StatementNode";

/**
 * A single-column select in expression position — what `single()`
 * returns: a scalar select item, a comparison operand
 * (`users.balance.gt(subquery)`), or the list of an `in()` — it is the
 * `SingleColumnQuery` those accept as well as an expression. Its
 * references are the aliases the subquery leaves for the outer query
 * to resolve.
 */
export class SubqueryExpression<Type, Refs extends string> extends Expression<Type, Refs>
{
    /** The one selected column's cell type — what `in()` matches against. */
    public declare readonly $single: Type;

    /** The runtime twin of `$refs`: the aliases the subquery leaves for its outer query to resolve. */
    public readonly freeAliases: readonly string[];

    private readonly statement: SelectStatementNode | SetOperationNode;

    public constructor(
        statement: SelectStatementNode | SetOperationNode,
        freeAliases: readonly string[],
        cell: { readonly family: ColumnFamily; readonly decode: DeclaredDecode; readonly encryption?: ColumnEncryption }
    )
    {
        super({
            node: { kind: "subquery", statement },
            referencedAliases: freeAliases,
            family: cell.family,
            decode: cell.decode,
            isNeverNull: false,
            defaultKey: null,
            ...(cell.encryption === undefined ? {} : { encryption: cell.encryption }),
        });
        this.statement = statement;
        this.freeAliases = freeAliases;
    }

    public toSelectNode(): SelectStatementNode | SetOperationNode
    {
        return this.statement;
    }
}
