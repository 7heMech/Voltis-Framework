import { BooleanExpression, Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { NumericExpression } from "@voltis/modules/Database/Query/Expressions/NumericExpression";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { WindowExpression } from "@voltis/modules/Database/Query/Expressions/WindowExpression";
import type { AggregateNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";
import type { ExpressionParts } from "@voltis/modules/Database/Query/Expressions/Types/ExpressionParts";
import type { WindowSpec } from "@voltis/modules/Database/Query/Expressions/Types/WindowSpec";

/**
 * An aggregate call. Extends the numeric family at runtime — `count`,
 * `sum` and friends want `gt()` in `having` — while the `AggregateOf`
 * lens hides that surface where the aggregated family does not admit
 * it. `$as` is the function's own name, so a bare `count()` lands
 * under `count`.
 */
export class AggregateExpression<Type, Refs extends string, NeverNull extends boolean = false, Key extends string | null = string | null>
    extends NumericExpression<Type, Refs, NeverNull, Key>
{
    public readonly aggregateNode: AggregateNode;

    /** The aggregated expression's family, `null` for `count(*)` — what `distinct()` judges: ciphertext cannot be de-duplicated. */
    private readonly argumentFamily: ColumnFamily | null;

    public constructor(parts: ExpressionParts<Key> & { readonly node: AggregateNode }, argumentFamily: ColumnFamily | null)
    {
        super(parts);
        this.aggregateNode = parts.node;
        this.argumentFamily = argumentFamily;
    }

    /** `filter (where …)` — aggregates only the rows the condition admits. */
    public filter<OtherRefs extends string = never>(
        condition: BooleanExpression<OtherRefs, boolean>
    ): AggregateExpression<Type, Refs | OtherRefs, NeverNull, Key>
    {
        return new AggregateExpression({
            ...this.partsWith({ referencedAliases: Expression.mergeAliases(this.referencedAliases, condition.referencedAliases) }),
            node: { ...this.aggregateNode, filter: condition.node },
        }, this.argumentFamily);
    }

    /** `count(distinct …)` and friends; refused over an encrypted column, whose every token is distinct. */
    public distinct(): AggregateExpression<Type, Refs, NeverNull, Key>
    {
        if (this.argumentFamily === ColumnFamily.Encrypted)
        {
            throw new QueryBuildError(
                "distinct() cannot de-duplicate an encrypted column's cells — ciphertext is randomised per encryption, so every token is " +
                "distinct and count(distinct …) would be the row count; count the distinct plaintexts in the application"
            );
        }

        return new AggregateExpression({
            ...this.partsWith({}),
            node: { ...this.aggregateNode, distinct: true },
        }, this.argumentFamily);
    }

    /** The aggregate over a window — a window function whose name is the aggregate's; a distinct aggregate has no window form. */
    public over<OtherRefs extends string = never>(
        window: WindowSpec<OtherRefs> | string
    ): WindowExpression<Type, Refs | OtherRefs, NeverNull, Key>
    {
        if (this.aggregateNode.distinct)
        {
            throw new QueryBuildError(
                "over() cannot window a distinct aggregate — the server has no distinct form for a window function (SQLSTATE 0A000); " +
                "drop distinct() (count() rather than countDistinct()), or de-duplicate in a subquery and window over that"
            );
        }

        const resolved = WindowExpression.resolveWindow(window);

        return new WindowExpression({
            ...this.partsWith({ referencedAliases: Expression.mergeAliases(this.referencedAliases, resolved.referencedAliases) }),
            node: {
                kind: "window_function",
                name: this.aggregateNode.name,
                arguments: this.aggregateNode.arguments,
                filter: this.aggregateNode.filter,
                over: resolved.over,
            },
        });
    }
}
