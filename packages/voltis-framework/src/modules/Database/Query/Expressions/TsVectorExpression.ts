import { BinaryOperator } from "#voltis/modules/Database/Query/Ast/BinaryOperator";
import { BooleanExpression, Expression } from "#voltis/modules/Database/Query/Expressions/Expression";
import { TsQueryExpression } from "#voltis/modules/Database/Query/Expressions/TsQueryExpression";
import { TsQueryParser } from "#voltis/modules/Database/Query/Ast/TsQueryParser";
import type { ExpressionParts } from "#voltis/modules/Database/Query/Expressions/Types/ExpressionParts";
import type { FullTextOperators } from "#voltis/modules/Database/Query/Expressions/Types/FullTextOperators";

/**
 * The full-text family: a `tsvector` column or `text.toTsVector(...)`.
 * `matches(text)` parses through `websearch_to_tsquery` — never a
 * syntax error on user input — under this vector's configuration when
 * it has one; `matches(tsQuery)` takes an explicitly parsed query.
 */
export class TsVectorExpression<Type, Refs extends string, NeverNull extends boolean = false>
    extends Expression<Type, Refs, NeverNull>
    implements FullTextOperators<Refs>
{
    public declare readonly $family: "fulltext";

    public constructor(
        parts: ExpressionParts,
        public readonly configuration: string | null
    )
    {
        super(parts);
    }

    public matches<OtherRefs extends string = never>(query: string | TsQueryExpression<OtherRefs>): BooleanExpression<Refs | OtherRefs>
    {
        const queryExpression = query instanceof TsQueryExpression
            ? query
            : TsQueryExpression.parse(TsQueryParser.WebSearch, this.configuration, query);

        return new BooleanExpression(
            { kind: "binary", operator: BinaryOperator.FullTextMatch, left: this.node, right: queryExpression.node },
            Expression.mergeAliases(this.referencedAliases, queryExpression.referencedAliases)
        );
    }
}
