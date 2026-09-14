import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import type { TsQueryNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";
import type { TsQueryParser } from "@voltis/modules/Database/Query/Ast/TsQueryParser";

/** A parsed full-text query — the right-hand side of `matches` and the argument of the rank functions. */
export class TsQueryExpression<Refs extends string> extends Expression<string, Refs>
{
    public declare readonly $family: "fulltext";

    public constructor(node: TsQueryNode, referencedAliases: readonly string[])
    {
        super({
            node,
            referencedAliases,
            family: ColumnFamily.Fulltext,
            decode: DeclaredDecode.None,
            isNeverNull: false,
            defaultKey: null,
        });
    }

    /** Parses search text with the given parser; the configuration binds as `regconfig` (`null` → the server's default). */
    public static parse(parser: TsQueryParser, configuration: string | null, text: string): TsQueryExpression<never>
    {
        TsQueryExpression.requireConfigurationName(configuration);

        return new TsQueryExpression(
            { kind: "tsquery", parser, configuration, text: { kind: "bind", value: text, castTo: null } },
            []
        );
    }

    /** A configuration that binds as `regconfig` anywhere — a parsed query or `ts_headline`'s own argument — is checked here, so an empty or NUL-bearing name never reaches the wire. */
    public static requireConfigurationName(configuration: string | null): void
    {
        if (configuration !== null && (configuration.length === 0 || configuration.includes("\0")))
        {
            throw new QueryBuildError("a text search configuration name must be non-empty");
        }
    }
}
