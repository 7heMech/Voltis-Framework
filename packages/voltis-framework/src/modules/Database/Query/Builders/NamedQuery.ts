import { ColumnReferenceFactory } from "@voltis/modules/Database/Query/Expressions/Columns/ColumnReferenceFactory";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { QueryGrammarResolver } from "@voltis/modules/Database/Query/Grammar/QueryGrammarResolver";
import { SPLICE_INTO } from "@voltis/modules/Database/Sql/SpliceProtocol";
import type { ColumnExpression } from "@voltis/modules/Database/Query/Expressions/Columns/ColumnExpression";
import type { CteNode, SubquerySourceNode } from "@voltis/modules/Database/Query/Ast/SourceNode";
import type { SelectStatementNode, SetOperationNode, WriteStatementNode } from "@voltis/modules/Database/Query/Ast/StatementNode";
import type { SelectedItem } from "@voltis/modules/Database/Query/Builders/Types/SelectedItem";
import type { SourceFamilies } from "@voltis/modules/Database/Query/Builders/Types/QueryState";
import type { SpliceSink } from "@voltis/modules/Database/Sql/Types/SpliceSink";
import type { SqlDialect } from "@voltis/modules/Database/Sql/SqlDialect";
import type { SqlSpliceable } from "@voltis/modules/Database/Sql/SpliceProtocol";

/**
 * What `.as(name)` returns: a select standing as a row source — one
 * column object per output key as an OWN property (so `busy.email` is
 * the column), built over the expression that produced the key so it
 * keeps that expression's family, casts and decode — plus the
 * `$`-prefixed metadata that can never collide with a key (an output
 * key may not start with `$`). Used without `with()` it inlines as a
 * subquery; with it, it is a CTE — one `.as()`, two placements. Over a
 * write's returning clause it is a data-modifying CTE, which stands
 * only inside `with()` and is refused wherever it would inline. The
 * `NamedQueryTable` type is the lens that names the column properties;
 * `as()` performs that ONE cast.
 *
 * Every internal member is `$`-prefixed for the same reason the
 * metadata is: the column properties own the plain namespace.
 */
export class NamedQuery<Alias extends string, Row extends object, Families extends SourceFamilies, Free extends string> implements SqlSpliceable
{
    public declare readonly $row: Row;
    public declare readonly $families: Families;
    public declare readonly $free: Free;

    public readonly $alias: Alias;
    public readonly $isRecursive: boolean;
    public readonly $columns: readonly ColumnExpression[];

    /** The runtime twin of `$free`: the aliases the query leaves for an outer query to resolve. */
    public readonly $freeAliases: readonly string[];

    private readonly $statement: SelectStatementNode | SetOperationNode | WriteStatementNode;

    public constructor(
        alias: Alias,
        statement: SelectStatementNode | SetOperationNode | WriteStatementNode,
        columns: readonly ColumnExpression[],
        freeAliases: readonly string[],
        isRecursive: boolean
    )
    {
        if (alias.length === 0 || alias.includes("\0"))
        {
            throw new QueryBuildError("a query name must be a non-empty name without NUL characters");
        }

        if (alias === "__proto__")
        {
            throw new QueryBuildError("a query name cannot be '__proto__' — as a row key it would set the prototype, not a property");
        }

        for (const column of columns)
        {
            if (column.$column.startsWith("$"))
            {
                throw new QueryBuildError(
                    `an output key may not start with '$' — the prefix is reserved for the named query's metadata (key '${column.$column}')`
                );
            }

            Object.defineProperty(this, column.$column, { value: column, enumerable: true, writable: false, configurable: false });
        }

        this.$alias = alias;
        this.$isRecursive = isRecursive;
        this.$columns = columns;
        this.$freeAliases = freeAliases;
        this.$statement = statement;
    }

    /** A named query over a select's flat items: one column per visible key, derived from the expression behind it. */
    public static over(
        alias: string,
        statement: SelectStatementNode | SetOperationNode | WriteStatementNode,
        items: readonly SelectedItem[],
        freeAliases: readonly string[],
        isRecursive: boolean
    ): NamedQuery<string, object, SourceFamilies, string>
    {
        const columns = items
            .filter((item) => item.hidden === false)
            .map((item) => ColumnReferenceFactory.deriveFrom(
                { tableAlias: alias, propertyName: item.key, columnName: item.key },
                item.expression
            ));

        return new NamedQuery(alias, statement, columns, freeAliases, isRecursive);
    }

    /** As a row source: inlined, unless an enclosing `with` declares the name — then the grammar emits the name alone. */
    public $toSourceNode(): SubquerySourceNode
    {
        return { kind: "subquery_source", statement: this.$statement, alias: this.$alias };
    }

    public $toCteNode(): CteNode
    {
        return { kind: "cte", name: this.$alias, statement: this.$statement, recursive: this.$isRecursive, columnNames: null };
    }

    public [SPLICE_INTO](sink: SpliceSink, dialect: SqlDialect): void
    {
        QueryGrammarResolver.resolve(dialect).spliceSource(this.$toSourceNode(), sink);
    }
}
