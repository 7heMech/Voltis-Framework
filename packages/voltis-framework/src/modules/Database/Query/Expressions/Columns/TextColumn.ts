import { TextExpression } from "#voltis/modules/Database/Query/Expressions/TextExpression";
import type { CellType } from "#voltis/modules/Database/Schema/Types/CellType";
import type { ColumnIdentity } from "#voltis/modules/Database/Query/Expressions/Types/ColumnIdentity";
import type { ColumnState } from "#voltis/modules/Database/Schema/Types/ColumnState";
import type { ExpressionParts } from "#voltis/modules/Database/Query/Expressions/Types/ExpressionParts";

/**
 * The runtime column reference of the text family: its family
 * expression's whole surface plus the identity the selection machinery
 * reads — table alias and property name — with the declaration state
 * and SQL type as phantoms. `ColumnReference` is the lens over it.
 * Built by `ColumnReferenceFactory`, from a declaration (a table's
 * column) or from the expression that produced it (a named query's).
 */
export class TextColumn<Alias extends string, Name extends string, State extends ColumnState, SqlType extends string>
    extends TextExpression<CellType<State>, Alias>
{
    public declare readonly $state: State;
    public declare readonly $sqlType: SqlType;

    public readonly $table: Alias;
    public readonly $column: Name;

    public constructor(identity: ColumnIdentity<Alias, Name>, parts: ExpressionParts, supportsPatternOperators: boolean)
    {
        super(parts, { supportsPatternOperators });
        this.$table = identity.tableAlias;
        this.$column = identity.propertyName;
    }
}
