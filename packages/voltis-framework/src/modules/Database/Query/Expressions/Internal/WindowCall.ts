import { WindowExpression } from "#voltis/modules/Database/Query/Expressions/WindowExpression";
import { ColumnFamily } from "#voltis/modules/Database/Schema/Types/ColumnFamily";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import type { AnyExpression } from "#voltis/modules/Database/Query/Expressions/FamilyExpressionFactory";
import type { DeclaredDecode } from "#voltis/modules/Database/Schema/Types/DeclaredDecode";
import type { ExpressionNode } from "#voltis/modules/Database/Query/Ast/ExpressionNode";
import type { WindowFunctionName } from "#voltis/modules/Database/Query/Ast/WindowFunctionName";

/** The window-function node behind every window helper — `over` is `null` until `.over(...)` supplies it. */
export class WindowCall
{
    public static build<Type, Refs extends string, NeverNull extends boolean, Key extends string>(
        name: WindowFunctionName,
        argumentNodes: readonly ExpressionNode[],
        source: AnyExpression | null,
        cell: { readonly family: ColumnFamily; readonly decode: DeclaredDecode; readonly isNeverNull: NeverNull },
        defaultKey: Key
    ): WindowExpression<Type, Refs, NeverNull, Key>
    {
        if (source !== null && source.family === ColumnFamily.Encrypted)
        {
            throw new QueryBuildError(`${name}() cannot window over an encrypted column — the database holds only its ciphertext`);
        }

        return new WindowExpression<Type, Refs, NeverNull, Key>({
            node: { kind: "window_function", name, arguments: argumentNodes, filter: null, over: null },
            referencedAliases: source?.referencedAliases ?? [],
            family: cell.family,
            decode: cell.decode,
            isNeverNull: cell.isNeverNull,
            defaultKey,
        });
    }
}
