import { ColumnExpressionParts } from "@voltis/modules/Database/Query/Expressions/Internal/ColumnExpressionParts";
import { VectorExpression } from "@voltis/modules/Database/Query/Expressions/VectorExpression";
import type { VectorColumnDefinition } from "@voltis/modules/Database/Schema/Columns/VectorColumnDefinition";
import type { CellType } from "@voltis/modules/Database/Schema/Types/CellType";
import type { ColumnIdentity } from "@voltis/modules/Database/Query/Expressions/Types/ColumnIdentity";
import type { ColumnState } from "@voltis/modules/Database/Schema/Types/ColumnState";

/**
 * The runtime column reference of the vector family: its family
 * expression's whole surface plus the identity the selection machinery
 * reads — table alias, property name, declaration state and SQL type.
 * `ColumnReference` is the lens over it.
 */
export class VectorColumn<Alias extends string, Name extends string, State extends ColumnState, SqlType extends string>
    extends VectorExpression<CellType<State>, Alias>
{
    public declare readonly $state: State;
    public declare readonly $sqlType: SqlType;

    public readonly $table: Alias;
    public readonly $column: Name;
    public readonly $definition: VectorColumnDefinition<State>;

    public constructor(identity: ColumnIdentity<Alias, Name>, definition: VectorColumnDefinition<State>)
    {
        super(ColumnExpressionParts.build(identity, definition), definition.dimensions);
        this.$table = identity.tableAlias;
        this.$column = identity.propertyName;
        this.$definition = definition;
    }
}
