import type { BooleanExpression } from "#voltis/modules/Database/Query/Expressions/Expression";
import type { TsQueryExpression } from "#voltis/modules/Database/Query/Expressions/TsQueryExpression";

/**
 * `matches(searchText)` parses the text with `websearch_to_tsquery`
 * (never a syntax error on user input); `matches(tsQuery)` takes an
 * explicitly parsed query. `configuration` is the text search
 * configuration the vector was declared or derived under — `null`
 * leaves a search-text query to the session default — and is what
 * `tsRank()` / `tsRankCd()` parse their string queries under.
 */
export interface FullTextOperators<Refs extends string>
{
    readonly configuration: string | null;

    matches<OtherRefs extends string = never>(query: string | TsQueryExpression<OtherRefs>): BooleanExpression<Refs | OtherRefs>;
}
