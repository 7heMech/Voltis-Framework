import { ColumnFamily } from "#voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "#voltis/modules/Database/Schema/Types/DeclaredDecode";
import { Expression } from "#voltis/modules/Database/Query/Expressions/Expression";
import { TableReference } from "#voltis/modules/Database/Schema/TableReference";
import type { FragmentInterpolation } from "#voltis/modules/Database/Query/Expressions/Types/FragmentInterpolation";
import type { SqlFragment } from "#voltis/modules/Database/Sql/SqlFragment";

/**
 * The one escape hatch: a typed `sql` fragment whose
 * interpolations bind or splice by the tagged-template rules, widened
 * by column and table references. Its result type is the declared
 * generic — `unknown` when omitted, which keeps it out of typed
 * positions until the developer says what it is — its references are
 * the interpolated columns' tables, and it is never marked never-null.
 */
export class SqlFragmentExpression<Type, Refs extends string = never> extends Expression<Type, Refs>
{
    public declare readonly $family: "opaque";

    public constructor(public readonly fragment: SqlFragment<FragmentInterpolation>)
    {
        super({
            node: { kind: "sql_fragment", fragment },
            referencedAliases: SqlFragmentExpression.collectAliases(fragment.values),
            family: ColumnFamily.Opaque,
            decode: DeclaredDecode.None,
            isNeverNull: false,
            defaultKey: null,
        });
    }

    private static collectAliases(values: readonly FragmentInterpolation[]): readonly string[]
    {
        const lists: (readonly string[])[] = [];

        for (const value of values)
        {
            if (value instanceof Expression)
            {
                lists.push(value.referencedAliases);
            }
            else if (value instanceof TableReference)
            {
                lists.push([value.$alias]);
            }
        }

        return Expression.mergeAliases(...lists);
    }
}
