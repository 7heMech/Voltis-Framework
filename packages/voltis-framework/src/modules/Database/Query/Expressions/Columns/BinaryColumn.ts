import { BinaryDataExpression } from "#voltis/modules/Database/Query/Expressions/BinaryDataExpression";
import type { CellType } from "#voltis/modules/Database/Schema/Types/CellType";
import type { ColumnIdentity } from "#voltis/modules/Database/Query/Expressions/Types/ColumnIdentity";
import type { ColumnState } from "#voltis/modules/Database/Schema/Types/ColumnState";
import type { ExpressionParts } from "#voltis/modules/Database/Query/Expressions/Types/ExpressionParts";

/**
 * The runtime column reference of the binary family: its family
 * expression's whole surface plus the identity the selection machinery
 * reads — table alias and property name — with the declaration state
 * and SQL type as phantoms. `ColumnReference` is the lens over it.
 * Built by `ColumnReferenceFactory`, from a declaration (a table's
 * column) or from the expression that produced it (a named query's).
 */
export class BinaryColumn<Alias extends string, Name extends string, State extends ColumnState, SqlType extends string>
    extends BinaryDataExpression<CellType<State>, Alias>
{
    public declare readonly $state: State;
    public declare readonly $sqlType: SqlType;

    public readonly $table: Alias;
    public readonly $column: Name;

    public constructor(identity: ColumnIdentity<Alias, Name>, parts: ExpressionParts)
    {
        super(parts);
        this.$table = identity.tableAlias;
        this.$column = identity.propertyName;
    }
}
