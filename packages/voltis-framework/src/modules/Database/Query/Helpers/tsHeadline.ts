import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import { FamilyExpressionFactory } from "@voltis/modules/Database/Query/Expressions/FamilyExpressionFactory";
import { SqlFunctionName } from "@voltis/modules/Database/Query/Ast/SqlFunctionName";
import { TextExpression } from "@voltis/modules/Database/Query/Expressions/TextExpression";
import { TsQueryExpression } from "@voltis/modules/Database/Query/Expressions/TsQueryExpression";
import { TsQueryParser } from "@voltis/modules/Database/Query/Ast/TsQueryParser";
import type { ExpressionNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";

/** `ts_headline([config,] document, query)` — the document with matches highlighted; a search-text query parses under the given configuration; lands under `tsHeadline`. */
export function tsHeadline<Refs extends string, OtherRefs extends string = never>(
    document: Expression<string | null, Refs, boolean>,
    query: string | TsQueryExpression<OtherRefs>,
    configuration: string | null = null
): TextExpression<string | null, Refs | OtherRefs, false, "tsHeadline">
{
    FamilyExpressionFactory.requireUnencrypted("tsHeadline()", [document]);
    // Checked here as well as inside parse(): a parsed query skips the parser, and the configuration still binds as regconfig.
    TsQueryExpression.requireConfigurationName(configuration);

    const queryExpression = query instanceof TsQueryExpression
        ? query
        : TsQueryExpression.parse(TsQueryParser.WebSearch, configuration, query);
    const configurationNodes: ExpressionNode[] = configuration === null
        ? []
        : [{
            kind: "bind",
            value: configuration,
            castTo: { kind: "sql_type", typeName: "regconfig", schemaName: null, isUserDefined: false, isArray: false },
        }];

    return new TextExpression<string | null, Refs | OtherRefs, false, "tsHeadline">({
        node: { kind: "function", name: SqlFunctionName.TsHeadline, arguments: [...configurationNodes, document.node, queryExpression.node] },
        referencedAliases: Expression.mergeAliases(document.referencedAliases, queryExpression.referencedAliases),
        family: ColumnFamily.Text,
        decode: DeclaredDecode.None,
        isNeverNull: false,
        defaultKey: "tsHeadline",
    });
}
