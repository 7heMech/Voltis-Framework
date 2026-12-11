import { BooleanExpression, Expression } from "#voltis/modules/Database/Query/Expressions/Expression";
import { ColumnFamily } from "#voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "#voltis/modules/Database/Schema/Types/DeclaredDecode";
import { BindNodes } from "#voltis/modules/Database/Query/Expressions/Internal/BindNodes";
import { FamilyExpressionFactory } from "#voltis/modules/Database/Query/Expressions/FamilyExpressionFactory";
import { LensCast } from "#voltis/modules/Database/Query/Expressions/Internal/LensCast";
import type { AnyExpression } from "#voltis/modules/Database/Query/Expressions/FamilyExpressionFactory";
import type { BranchFamily, BranchRefs, BranchType, CaseFamily } from "#voltis/modules/Database/Query/Expressions/Types/CaseBranch";
import type { CaseNode, ExpressionNode } from "#voltis/modules/Database/Query/Ast/ExpressionNode";
import type { ExpressionParts } from "#voltis/modules/Database/Query/Expressions/Types/ExpressionParts";
import type { OperatorsForFamily } from "#voltis/modules/Database/Query/Expressions/Types/OperatorsForFamily";

/**
 * `caseWhen(condition, value).when(...).else(value)`, typed by its
 * branches: every `when` widens the result by its value's type, and
 * without `else` the result carries `| null`. The family settles on
 * the first expression branch (a value branch alone leaves it opaque),
 * at the type level and at runtime alike, and `else()` closes the
 * expression into that family's class — so a numeric `case` keeps
 * `gt()` and an enum `case` keeps its casts.
 */
export class CaseExpression<Type, Refs extends string, Family extends ColumnFamily = "opaque"> extends Expression<Type | null, Refs>
{
    public declare readonly $family: Family;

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
    public static start<Branch, Refs extends string>(
        condition: BooleanExpression<Refs, boolean>,
        value: Branch
    ): CaseExpression<BranchType<Branch>, Refs | BranchRefs<Branch>, BranchFamily<Branch>>
    {
        FamilyExpressionFactory.requireUnencrypted("caseWhen()", [value]);

        const source = value instanceof Expression ? value : null;

        return new CaseExpression(
            {
                node: { kind: "case", branches: [{ condition: condition.node, result: CaseExpression.valueNode(value, "caseWhen()") }], otherwise: null },
                referencedAliases: Expression.mergeAliases(condition.referencedAliases, source?.referencedAliases ?? []),
                family: source?.family ?? ColumnFamily.Opaque,
                decode: source?.decode ?? DeclaredDecode.None,
                isNeverNull: false,
                defaultKey: null,
            },
            source
        );
    }

    public when<Branch, OtherRefs extends string = never>(
        condition: BooleanExpression<OtherRefs, boolean>,
        value: Branch
    ): CaseExpression<Type | BranchType<Branch>, Refs | OtherRefs | BranchRefs<Branch>, CaseFamily<Family, Branch>>
    {
        FamilyExpressionFactory.requireUnencrypted("when()", [value]);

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
                    branches: [...this.caseNode.branches, { condition: condition.node, result: CaseExpression.valueNode(value, "when()") }],
                },
            },
            this.familySource ?? source
        );
    }

    public else<Branch>(
        value: Branch
    ): OperatorsForFamily<CaseFamily<Family, Branch>, Type | BranchType<Branch>, Refs | BranchRefs<Branch>>
    {
        FamilyExpressionFactory.requireUnencrypted("else()", [value]);

        const source = value instanceof Expression ? value : null;
        const familySource = this.familySource ?? source;
        const parts = this.partsWith({
            node: { ...this.caseNode, otherwise: CaseExpression.valueNode(value, "else()") },
            referencedAliases: Expression.mergeAliases(this.referencedAliases, source?.referencedAliases ?? []),
            family: familySource?.family ?? ColumnFamily.Opaque,
            decode: familySource?.decode ?? DeclaredDecode.None,
        });

        return LensCast.narrow(familySource === null
            ? new Expression(parts)
            : FamilyExpressionFactory.deriveFrom(familySource, parts));
    }

    private static valueNode(value: unknown, verb: string): ExpressionNode
    {
        return value instanceof Expression ? value.node : BindNodes.plain(value, `the value given to ${verb}`);
    }
}
