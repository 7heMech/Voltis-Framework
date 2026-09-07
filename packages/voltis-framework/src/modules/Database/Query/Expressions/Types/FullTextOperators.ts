import type { BooleanExpression } from "@voltis/modules/Database/Query/Expressions/Expression";
import type { TsQueryExpression } from "@voltis/modules/Database/Query/Expressions/TsQueryExpression";

/**
 * `matches(searchText)` parses the text with `websearch_to_tsquery`
 * (never a syntax error on user input); `matches(tsQuery)` takes an
 * explicitly parsed query.
 */
export interface FullTextOperators<Refs extends string>
{
    matches<OtherRefs extends string = never>(query: string | TsQueryExpression<OtherRefs>): BooleanExpression<Refs | OtherRefs>;
}
