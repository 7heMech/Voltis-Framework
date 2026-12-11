import { SqlFragment } from "#voltis/modules/Database/Sql/SqlFragment";
import { SqlFragmentExpression } from "#voltis/modules/Database/Query/Expressions/SqlFragmentExpression";
import type { FragmentInterpolation } from "#voltis/modules/Database/Query/Expressions/Types/FragmentInterpolation";

/**
 * The free `sql` tag — a typed fragment expression that composes into
 * a query (`select`, `where`, `orderBy`); `db().sql` is the bound twin
 * that executes. Column and table references splice as escaped
 * identifiers, nested fragments inline, and every other interpolation
 * binds — the tagged compiler's rules, widened by the two builder-owned
 * kinds. The result type is the generic, `unknown` when omitted.
 */
export function sql<Type = unknown>(
    strings: TemplateStringsArray,
    ...values: readonly FragmentInterpolation[]
): SqlFragmentExpression<Type>
{
    return new SqlFragmentExpression(new SqlFragment<FragmentInterpolation>(strings, values));
}
