import { AliasedExpression, Expression } from "#voltis/modules/Database/Query/Expressions/Expression";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { VectorExpression } from "#voltis/modules/Database/Query/Expressions/VectorExpression";
import type { AnyExpression } from "#voltis/modules/Database/Query/Expressions/FamilyExpressionFactory";
import type { ColumnExpression } from "#voltis/modules/Database/Query/Expressions/Columns/ColumnExpression";
import type { ProjectionItemNode } from "#voltis/modules/Database/Query/Ast/ProjectionNode";
import type { SelectedItem } from "#voltis/modules/Database/Query/Builders/Types/SelectedItem";

/**
 * Turns what `select()` and `returning()` are handed into selected
 * items: a column lands under its property, an aliased expression under
 * its alias, a free function under its default key, and a table
 * reference or column set expands to its columns. The runtime half of
 * the compile-time selection machinery — one owner, so a select list
 * and a returning list resolve by exactly the same rules.
 */
export class SelectionResolver
{
    public static resolve(items: readonly unknown[], verb: string): readonly SelectedItem[]
    {
        const resolved: SelectedItem[] = [];

        for (const item of items)
        {
            if (item instanceof AliasedExpression)
            {
                resolved.push({ key: item.$as, expression: item.expression, hidden: false });
            }
            else if (item instanceof Expression)
            {
                resolved.push({ key: SelectionResolver.ownKeyOf(item, verb), expression: item, hidden: false });
            }
            else if (SelectionResolver.isColumnSource(item))
            {
                for (const column of item.$columns)
                {
                    resolved.push({ key: column.$column, expression: column, hidden: false });
                }
            }
            else
            {
                throw new QueryBuildError(
                    `${verb} takes column references, aliased expressions, free functions, table references and column sets`
                );
            }
        }

        return resolved;
    }

    /** `value()` / `pluck()` accept any expression: its own key when it has one, a fallback otherwise — the key never reaches the caller. */
    public static itemFor(expression: AnyExpression, fallbackKey: string): SelectedItem
    {
        const ownKey = "$column" in expression && typeof expression.$column === "string" ? expression.$column : expression.$as;

        return { key: ownKey ?? fallbackKey, expression, hidden: false };
    }

    public static requireDistinctKeys(items: readonly SelectedItem[], listName: string): void
    {
        const seenKeys = new Set<string>();

        for (const item of items)
        {
            if (seenKeys.has(item.key))
            {
                throw new QueryBuildError(`${listName} lands two items on the output key '${item.key}' — alias one of them`);
            }

            seenKeys.add(item.key);
        }
    }

    public static projectionItemOf(item: SelectedItem): ProjectionItemNode
    {
        return {
            kind: "projection_item",
            expression: item.expression.node,
            outputKey: item.key,
            family: item.expression.family,
            decode: item.expression.decode,
            hidden: item.hidden,
            ...(item.expression.encryption === null ? {} : { encryption: item.expression.encryption }),
            ...(item.expression instanceof VectorExpression && item.expression.declaredDimensions !== null
                ? { dimensions: item.expression.declaredDimensions }
                : {}),
        };
    }

    /** The key an expression lands under on its own: a column's property, a free function's default key — anything else needs `.as()`. */
    private static ownKeyOf(expression: AnyExpression, verb: string): string
    {
        if ("$column" in expression && typeof expression.$column === "string")
        {
            return expression.$column;
        }

        if (expression.$as !== null)
        {
            return expression.$as;
        }

        throw new QueryBuildError(
            `a ${verb} item needs an output key — give the expression an alias with .as(name); columns and free functions carry their own`
        );
    }

    private static isColumnSource(item: unknown): item is { readonly $columns: readonly ColumnExpression[] }
    {
        return typeof item === "object" && item !== null && "$columns" in item && Array.isArray(item.$columns);
    }
}
