import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { SelectionResolver } from "@voltis/modules/Database/Query/Builders/Internal/SelectionResolver";
import { TableReference } from "@voltis/modules/Database/Schema/TableReference";
import type { CompiledQuery } from "@voltis/modules/Database/Query/Execution/Types/CompiledQuery";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
import type { ExpressionNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";
import type { KeysetContext } from "@voltis/modules/Database/Query/Execution/Types/KeysetContext";
import type { ProjectionItemNode } from "@voltis/modules/Database/Query/Ast/ProjectionNode";
import type { SourceLike } from "@voltis/modules/Database/Query/Builders/Types/SourceLike";

/**
 * What the two keyset walks share: the flat projection a walk needs
 * (the select list, or the single source's columns), the HIDDEN
 * entries that carry every key value of every row so the boundary of
 * the next batch or page can be read without the value joining the
 * row, and the nullability judgement — a keyset comparison against
 * NULL loses rows silently, so a key that can be NULL is refused up
 * front.
 */
export class KeysetProjection
{
    private static readonly HIDDEN_KEY_PREFIX = "voltis_keyset_";

    /** The visible items as projection nodes: the recorded selection, or one source's columns; a joined query with nothing selected has no row. */
    public static visibleItems(context: KeysetContext, verb: string): readonly ProjectionItemNode[]
    {
        if (context.selectedItems !== null)
        {
            return context.selectedItems.map((item) => SelectionResolver.projectionItemOf(item));
        }

        const [only] = context.sources;

        if (only === undefined || context.sources.length !== 1)
        {
            throw new QueryBuildError(
                `${verb} over a joined query with nothing selected has a nested shape and no row to walk — select the columns it should expose`
            );
        }

        return only.$columns.map((column) => SelectionResolver.projectionItemOf({ key: column.$column, expression: column, hidden: false }));
    }

    /** One hidden item per key expression, keyed by position; the assembler strips them and the walk reads them by their projection alias. */
    public static hiddenItems(keys: readonly ExpressionNode[]): readonly ProjectionItemNode[]
    {
        return keys.map((expression, index): ProjectionItemNode => ({
            kind: "projection_item",
            expression,
            outputKey: `${KeysetProjection.HIDDEN_KEY_PREFIX}${index}`,
            family: ColumnFamily.Opaque,
            decode: DeclaredDecode.None,
            hidden: true,
        }));
    }

    /** The key values of one driver row, in key order, read from the hidden entries. */
    public static keyCellsOf(driverRow: DatabaseRow, compiled: CompiledQuery): readonly DatabaseValue[]
    {
        return compiled.projection.entries
            .filter((entry) => entry.hidden)
            .map((entry) =>
            {
                if (Object.hasOwn(driverRow, entry.alias) === false)
                {
                    throw new QueryBuildError(`the driver row carries no keyset cell '${entry.alias}' — the projection and the statement disagree`);
                }

                return driverRow[entry.alias];
            });
    }

    /**
     * Whether a key expression can never be NULL: an expression that
     * declares itself never-null (a `coalesce`, a primary key), or a
     * declared NOT NULL column of a table source. A named query's
     * columns and every other expression are treated as nullable —
     * `coalesce()` is the way to promise otherwise.
     */
    public static isNeverNull(expression: ExpressionNode, isNeverNullExpression: boolean, sources: readonly SourceLike[]): boolean
    {
        if (isNeverNullExpression)
        {
            return true;
        }

        if (expression.kind !== "column")
        {
            return false;
        }

        const source = sources.find((candidate) => candidate.$alias === expression.table);

        if (source instanceof TableReference === false)
        {
            return false;
        }

        const tableSource = source as TableReference<string, never>;

        if (tableSource.$definition.hasColumn(expression.property) === false)
        {
            return false;
        }

        const definition = tableSource.$definition.column(expression.property).definition;

        return definition.isNullable === false || definition.isPrimary;
    }
}
