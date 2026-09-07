import { ColumnExpressionParts } from "@voltis/modules/Database/Query/Expressions/Internal/ColumnExpressionParts";
import { BooleanExpression } from "@voltis/modules/Database/Query/Expressions/Expression";
import type { ColumnDefinition } from "@voltis/modules/Database/Schema/ColumnDefinition";
import type { CellType } from "@voltis/modules/Database/Schema/Types/CellType";
import type { ColumnIdentity } from "@voltis/modules/Database/Query/Expressions/Types/ColumnIdentity";
import type { ColumnState } from "@voltis/modules/Database/Schema/Types/ColumnState";

/**
 * The runtime column reference of the boolean family: its family
 * expression's whole surface plus the identity the selection machinery
 * reads — table alias, property name, declaration state and SQL type.
 * `ColumnReference` is the lens over it.
 */
export class BooleanColumn<Alias extends string, Name extends string, State extends ColumnState, SqlType extends string>
    extends BooleanExpression<Alias, false, Extract<CellType<State>, boolean | null>>
{
    public declare readonly $state: State;
    public declare readonly $sqlType: SqlType;

    public readonly $table: Alias;
    public readonly $column: Name;
    public readonly $definition: ColumnDefinition<State, "boolean", SqlType>;

    public constructor(identity: ColumnIdentity<Alias, Name>, definition: ColumnDefinition<State, "boolean", SqlType>)
    {
        const parts = ColumnExpressionParts.build(identity, definition);
        super(parts.node, parts.referencedAliases);
        this.$table = identity.tableAlias;
        this.$column = identity.propertyName;
        this.$definition = definition;
    }
}
