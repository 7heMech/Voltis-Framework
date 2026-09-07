import { TsQueryExpression } from "@voltis/modules/Database/Query/Expressions/TsQueryExpression";
import { TsQueryParser } from "@voltis/modules/Database/Query/Ast/TsQueryParser";

/** `to_tsquery` — the strict parser, an explicit opt-in that raises a syntax error on malformed input; the configuration binds as `regconfig` (`null` → the server's default). */
export function tsQuery(configuration: string | null, text: string): TsQueryExpression<never>
{
    return TsQueryExpression.parse(TsQueryParser.Strict, configuration, text);
}
