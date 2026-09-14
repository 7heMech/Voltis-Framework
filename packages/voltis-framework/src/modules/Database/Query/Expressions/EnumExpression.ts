import { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import type { BindNode, ExpressionNode, SqlTypeNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
import type { EnumTypeIdentity } from "@voltis/modules/Database/Query/Expressions/Types/EnumTypeIdentity";
import type { ExpressionParts } from "@voltis/modules/Database/Query/Expressions/Types/ExpressionParts";

/**
 * The enum family: equality, membership, null tests and ordering
 * (declaration order) — nothing pattern-shaped, because an enum is not
 * text. Every bound value carries the type's cast (`$n::"plan"`, the
 * list `$n::"plan"[]`), so a value compares as the enum on every path.
 */
export class EnumExpression<Type, Refs extends string, NeverNull extends boolean = false>
    extends Expression<Type, Refs, NeverNull>
{
    public declare readonly $family: "enum";

    public constructor(
        parts: ExpressionParts,
        public readonly enumType: EnumTypeIdentity
    )
    {
        super(parts);
    }

    protected override bindComparand(value: DatabaseValue): ExpressionNode
    {
        return { kind: "bind", value, castTo: this.typeNode(false) };
    }

    protected override bindComparandList(values: readonly DatabaseValue[]): BindNode
    {
        return { kind: "bind", value: values, castTo: this.typeNode(true) };
    }

    private typeNode(isArray: boolean): SqlTypeNode
    {
        return {
            kind: "sql_type",
            typeName: this.enumType.typeName,
            schemaName: this.enumType.schemaName,
            isUserDefined: true,
            isArray,
        };
    }
}
