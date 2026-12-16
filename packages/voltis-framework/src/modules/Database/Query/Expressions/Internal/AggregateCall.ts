import { AggregateExpression } from "#voltis/modules/Database/Query/Expressions/AggregateExpression";
import { AggregateName } from "#voltis/modules/Database/Query/Ast/AggregateName";
import { ColumnFamily } from "#voltis/modules/Database/Schema/Types/ColumnFamily";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import type { AnyExpression } from "#voltis/modules/Database/Query/Expressions/FamilyExpressionFactory";
import type { DeclaredDecode } from "#voltis/modules/Database/Schema/Types/DeclaredDecode";

/** The aggregate node behind every aggregate helper; `argument: null` is `count(*)`. */
export class AggregateCall
{
    public static build<Type, Refs extends string, NeverNull extends boolean, Key extends string>(
        name: AggregateName,
        argument: AnyExpression | null,
        cell: { readonly family: ColumnFamily; readonly decode: DeclaredDecode; readonly isNeverNull: NeverNull },
        defaultKey: Key
    ): AggregateExpression<Type, Refs, NeverNull, Key>
    {
        // Counting a column counts its non-null cells, which ciphertext
        // answers honestly; every other aggregate would compute over it,
        // and `distinct()` refuses on the expression itself.
        if (argument !== null && argument.family === ColumnFamily.Encrypted && name !== AggregateName.Count)
        {
            throw new QueryBuildError(`${name}() cannot aggregate an encrypted column — the database holds only its ciphertext; read the rows and aggregate in the application`);
        }

        return new AggregateExpression<Type, Refs, NeverNull, Key>({
            node: { kind: "aggregate", name, arguments: argument === null ? [] : [argument.node], distinct: false, filter: null },
            referencedAliases: argument?.referencedAliases ?? [],
            family: cell.family,
            decode: cell.decode,
            isNeverNull: cell.isNeverNull,
            defaultKey,
        }, argument?.family ?? null);
    }
}
