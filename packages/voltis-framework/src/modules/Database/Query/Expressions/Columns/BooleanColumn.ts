import { BooleanExpression } from "#voltis/modules/Database/Query/Expressions/Expression";
import type { CellType } from "#voltis/modules/Database/Schema/Types/CellType";
import type { ColumnIdentity } from "#voltis/modules/Database/Query/Expressions/Types/ColumnIdentity";
import type { ColumnState } from "#voltis/modules/Database/Schema/Types/ColumnState";
import type { ExpressionParts } from "#voltis/modules/Database/Query/Expressions/Types/ExpressionParts";

/**
 * The runtime column reference of the boolean family: its family
 * expression's whole surface plus the identity the selection machinery
 * reads — table alias and property name — with the declaration state
 * and SQL type as phantoms. `ColumnReference` is the lens over it.
 * Built by `ColumnReferenceFactory`, from a declaration (a table's
 * column) or from the expression that produced it (a named query's).
 */
export class BooleanColumn<Alias extends string, Name extends string, State extends ColumnState, SqlType extends string>
    extends BooleanExpression<Alias, false, CellType<State> & (boolean | null)>
{
    public declare readonly $state: State;
    public declare readonly $sqlType: SqlType;

    public readonly $table: Alias;
    public readonly $column: Name;

    public constructor(identity: ColumnIdentity<Alias, Name>, parts: ExpressionParts)
    {
        super(parts.node, parts.referencedAliases, { isNeverNull: parts.isNeverNull, defaultKey: parts.defaultKey });
        this.$table = identity.tableAlias;
        this.$column = identity.propertyName;
    }
}
