import { TsQueryExpression } from "#voltis/modules/Database/Query/Expressions/TsQueryExpression";
import { TsQueryParser } from "#voltis/modules/Database/Query/Ast/TsQueryParser";

/** `phraseto_tsquery` — the words must appear in order; the configuration binds as `regconfig` (`null` → the server's default). */
export function phraseTsQuery(configuration: string | null, text: string): TsQueryExpression<never>
{
    return TsQueryExpression.parse(TsQueryParser.Phrase, configuration, text);
}
