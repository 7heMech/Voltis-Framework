import type { ColumnDefinitions } from "#voltis/modules/Database/Schema/Types/ColumnDefinitions";
import type { Expression } from "#voltis/modules/Database/Query/Expressions/Expression";
import type { SqlInterpolation } from "#voltis/modules/Database/Types/SqlInterpolation";
import type { TableReference } from "#voltis/modules/Database/Schema/TableReference";

/**
 * What a `${...}` in the query layer's `sql` fragment may hold: the
 * tagged compiler's whole domain plus the two builder-owned kinds — an
 * expression (a column reference splices as its escaped identifier, any
 * other expression as its compiled text) and a table reference (its
 * escaped, schema-qualified name).
 */
export type FragmentInterpolation =
    | SqlInterpolation
    | Expression<unknown, string, boolean>
    | TableReference<string, ColumnDefinitions>;
