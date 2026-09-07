import { BooleanExpression, Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import { BindNodes } from "@voltis/modules/Database/Query/Expressions/Internal/BindNodes";
import { FamilyExpressionFactory } from "@voltis/modules/Database/Query/Expressions/FamilyExpressionFactory";
import { LensCast } from "@voltis/modules/Database/Query/Expressions/Internal/LensCast";
import type { AnyExpression } from "@voltis/modules/Database/Query/Expressions/FamilyExpressionFactory";
import type { CaseNode, ExpressionNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";
import type { ExpressionParts } from "@voltis/modules/Database/Query/Expressions/Types/ExpressionParts";
import type { OperatorsForType } from "@voltis/modules/Database/Query/Expressions/Types/OperatorsForType";

/**
 * `caseWhen(condition, value).when(...).else(value)`, typed by its
 * branches: every `when` widens the result by its value's type, and
 * without `else` the result carries `| null`. `else()` closes the
 * expression into the family of the first expression branch (a value
 * branch alone makes it opaque), so a numeric `case` keeps `gt()`.
 */
export class CaseExpression<Type, Refs extends string> extends Expression<Type | null, Refs>
{
    public readonly caseNode: CaseNode;

    public constructor(
        parts: ExpressionParts & { readonly node: CaseNode },
        private readonly familySource: AnyExpression | null
    )
    {
        super(parts);
        this.caseNode = parts.node;
    }

    /** The first branch — what `caseWhen()` constructs. */
    public static start<Value, Refs extends string>(
        condition: BooleanExpression<Refs, boolean>,
        value: Value | Expression<Value, Refs, boolean>
    ): CaseExpression<Value, Refs>
    {
        const source = value instanceof Expression ? value : null;

        return new CaseExpression(
            {
                node: { kind: "case", branches: [{ condition: condition.node, result: CaseExpression.valueNode(value) }], otherwise: null },
                referencedAliases: Expression.mergeAliases(condition.referencedAliases, source?.referencedAliases ?? []),
                family: source?.family ?? ColumnFamily.Opaque,
                decode: source?.decode ?? DeclaredDecode.None,
                isNeverNull: false,
                defaultKey: null,
            },
            source
        );
    }

    public when<Value, OtherRefs extends string = never>(
        condition: BooleanExpression<OtherRefs, boolean>,
        value: Value | Expression<Value, OtherRefs, boolean>
    ): CaseExpression<Type | Value, Refs | OtherRefs>
    {
        const source = value instanceof Expression ? value : null;

        return new CaseExpression(
            {
                ...this.partsWith({
                    referencedAliases: Expression.mergeAliases(
                        this.referencedAliases,
                        condition.referencedAliases,
                        source?.referencedAliases ?? []
                    ),
                }),
                node: {
                    ...this.caseNode,
                    branches: [...this.caseNode.branches, { condition: condition.node, result: CaseExpression.valueNode(value) }],
                },
            },
            this.familySource ?? source
        );
    }

    public else<Value, OtherRefs extends string = never>(
        value: Value | Expression<Value, OtherRefs, boolean>
    ): OperatorsForType<Type | Value, Refs | OtherRefs>
    {
        const source = value instanceof Expression ? value : null;
        const familySource = this.familySource ?? source;
        const parts = this.partsWith({
            node: { ...this.caseNode, otherwise: CaseExpression.valueNode(value) },
            referencedAliases: Expression.mergeAliases(this.referencedAliases, source?.referencedAliases ?? []),
            family: familySource?.family ?? ColumnFamily.Opaque,
            decode: familySource?.decode ?? DeclaredDecode.None,
        });
        return LensCast.narrow(familySource === null
            ? new Expression(parts)
            : FamilyExpressionFactory.deriveFrom(familySource, parts));
    }

    private static valueNode(value: unknown): ExpressionNode
    {
        return value instanceof Expression ? value.node : BindNodes.plain(value);
    }
}
