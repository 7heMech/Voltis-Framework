import { TsQueryExpression } from "#voltis/modules/Database/Query/Expressions/TsQueryExpression";
import { TsQueryParser } from "#voltis/modules/Database/Query/Ast/TsQueryParser";

/** `plainto_tsquery` — every word must match; the configuration binds as `regconfig` (`null` → the server's default). */
export function plainTsQuery(configuration: string | null, text: string): TsQueryExpression<never>
{
    return TsQueryExpression.parse(TsQueryParser.Plain, configuration, text);
}
