import { TsQueryExpression } from "#voltis/modules/Database/Query/Expressions/TsQueryExpression";
import { TsQueryParser } from "#voltis/modules/Database/Query/Ast/TsQueryParser";

/** `websearch_to_tsquery` — the default parser, never a syntax error on user input; the configuration binds as `regconfig` (`null` → the server's default). */
export function webSearchTsQuery(configuration: string | null, text: string): TsQueryExpression<never>
{
    return TsQueryExpression.parse(TsQueryParser.WebSearch, configuration, text);
}
