import { ColumnExpressionParts } from "@voltis/modules/Database/Query/Expressions/Internal/ColumnExpressionParts";
import { TextExpression } from "@voltis/modules/Database/Query/Expressions/TextExpression";
import type { TextColumnDefinition } from "@voltis/modules/Database/Schema/Columns/TextColumnDefinition";
import type { CellType } from "@voltis/modules/Database/Schema/Types/CellType";
import type { ColumnIdentity } from "@voltis/modules/Database/Query/Expressions/Types/ColumnIdentity";
import type { ColumnState } from "@voltis/modules/Database/Schema/Types/ColumnState";

/**
 * The runtime column reference of the text family: its family
 * expression's whole surface plus the identity the selection machinery
 * reads — table alias, property name, declaration state and SQL type.
 * `ColumnReference` is the lens over it.
 */
export class TextColumn<Alias extends string, Name extends string, State extends ColumnState, SqlType extends string>
    extends TextExpression<CellType<State>, Alias>
{
    public declare readonly $state: State;
    public declare readonly $sqlType: SqlType;

    public readonly $table: Alias;
    public readonly $column: Name;
    public readonly $definition: TextColumnDefinition<State, SqlType>;

    public constructor(identity: ColumnIdentity<Alias, Name>, definition: TextColumnDefinition<State, SqlType>)
    {
        super(ColumnExpressionParts.build(identity, definition), { supportsPatternOperators: definition.hasPatternOperators });
        this.$table = identity.tableAlias;
        this.$column = identity.propertyName;
        this.$definition = definition;
    }
}
