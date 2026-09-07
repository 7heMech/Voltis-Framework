import { ColumnExpressionParts } from "@voltis/modules/Database/Query/Expressions/Internal/ColumnExpressionParts";
import { TemporalExpression } from "@voltis/modules/Database/Query/Expressions/TemporalExpression";
import type { TemporalColumnDefinition, TemporalSqlType } from "@voltis/modules/Database/Schema/Columns/TemporalColumnDefinition";
import type { CellType } from "@voltis/modules/Database/Schema/Types/CellType";
import type { ColumnIdentity } from "@voltis/modules/Database/Query/Expressions/Types/ColumnIdentity";
import type { ColumnState } from "@voltis/modules/Database/Schema/Types/ColumnState";

/**
 * The runtime column reference of the temporal family: its family
 * expression's whole surface plus the identity the selection machinery
 * reads — table alias, property name, declaration state and SQL type.
 * `ColumnReference` is the lens over it.
 */
export class TemporalColumn<Alias extends string, Name extends string, State extends ColumnState, SqlType extends string>
    extends TemporalExpression<CellType<State>, Alias>
{
    public declare readonly $state: State;
    public declare readonly $sqlType: SqlType;

    public readonly $table: Alias;
    public readonly $column: Name;
    public readonly $definition: TemporalColumnDefinition<State, TemporalSqlType>;

    public constructor(identity: ColumnIdentity<Alias, Name>, definition: TemporalColumnDefinition<State, TemporalSqlType>)
    {
        super(ColumnExpressionParts.build(identity, definition), definition.temporalKind);
        this.$table = identity.tableAlias;
        this.$column = identity.propertyName;
        this.$definition = definition;
    }
}
