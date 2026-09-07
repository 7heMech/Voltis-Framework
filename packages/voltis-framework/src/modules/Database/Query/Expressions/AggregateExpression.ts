import { BooleanExpression, Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import { NumericExpression } from "@voltis/modules/Database/Query/Expressions/NumericExpression";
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

    public constructor(parts: ExpressionParts<Key> & { readonly node: AggregateNode })
    {
        super(parts);
        this.aggregateNode = parts.node;
    }

    /** `filter (where …)` — aggregates only the rows the condition admits. */
    public filter<OtherRefs extends string = never>(
        condition: BooleanExpression<OtherRefs, boolean>
    ): AggregateExpression<Type, Refs | OtherRefs, NeverNull, Key>
    {
        return new AggregateExpression({
            ...this.partsWith({ referencedAliases: Expression.mergeAliases(this.referencedAliases, condition.referencedAliases) }),
            node: { ...this.aggregateNode, filter: condition.node },
        });
    }

    public distinct(): AggregateExpression<Type, Refs, NeverNull, Key>
    {
        return new AggregateExpression({
            ...this.partsWith({}),
            node: { ...this.aggregateNode, distinct: true },
        });
    }

    /** The aggregate over a window — a window function whose name is the aggregate's. */
    public over<OtherRefs extends string = never>(
        window: WindowSpec<OtherRefs> | string
    ): WindowExpression<Type, Refs | OtherRefs, NeverNull, Key>
    {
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
