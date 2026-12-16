import { ColumnFamily } from "#voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "#voltis/modules/Database/Schema/Types/DeclaredDecode";
import { InvalidCursorError } from "#voltis/modules/Database/Errors/InvalidCursorError";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { SelectionResolver } from "#voltis/modules/Database/Query/Builders/Internal/SelectionResolver";
import { SortDirection } from "#voltis/modules/Database/Query/Ast/SortDirection";
import { SqlTypeNodeFactory } from "#voltis/modules/Database/Query/Expressions/Internal/SqlTypeNodeFactory";
import { TableReference } from "#voltis/modules/Database/Schema/TableReference";
import type { ColumnDefinition } from "#voltis/modules/Database/Schema/ColumnDefinition";
import type { ColumnExpression } from "#voltis/modules/Database/Query/Expressions/Columns/ColumnExpression";
import type { ColumnState } from "#voltis/modules/Database/Schema/Types/ColumnState";
import type { CompiledQuery } from "#voltis/modules/Database/Query/Execution/Types/CompiledQuery";
import type { DatabaseRow } from "#voltis/modules/Database/Types/DatabaseRow";
import type { DatabaseValue } from "#voltis/modules/Database/Types/DatabaseValue";
import type { ExpressionNode } from "#voltis/modules/Database/Query/Ast/ExpressionNode";
import type { KeysetContext } from "#voltis/modules/Database/Query/Execution/Types/KeysetContext";
import type { KeysetJoinShape } from "#voltis/modules/Database/Query/Execution/Internal/KeysetJoinShape";
import type { OrderItemNode, ProjectionItemNode } from "#voltis/modules/Database/Query/Ast/ProjectionNode";
import type { SourceLike } from "#voltis/modules/Database/Query/Builders/Types/SourceLike";

/**
 * What the two keyset walks share: the flat projection a walk needs
 * (the select list, or the single source's columns), the HIDDEN
 * entries that carry every key value of every row so the boundary of
 * the next batch or page can be read without the value joining the
 * row, the tie-breaker items a primary key contributes, and the
 * nullability judgement — a keyset comparison against NULL loses rows
 * silently, so a key that can be NULL is refused up front.
 *
 * A TEMPORAL key's hidden entry is projected as the server's own text
 * (`created_at::text`) rather than the parsed value: the datetime
 * primitives carry milliseconds and the column carries microseconds,
 * and a boundary that lost its microseconds either repeats the
 * boundary row or skips everything sharing its millisecond. The text
 * round-trips exactly, and the predicate binds it back under the
 * key's own SQL type.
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

    /** One hidden item per key, keyed by position; the assembler strips them and the walk reads them by their projection alias. */
    public static hiddenItems(keys: readonly OrderItemNode[]): readonly ProjectionItemNode[]
    {
        return keys.map((key, index): ProjectionItemNode => ({
            kind: "projection_item",
            expression: KeysetProjection.boundaryExpressionOf(key),
            outputKey: `${KeysetProjection.HIDDEN_KEY_PREFIX}${index}`,
            family: key.temporalKind === null ? ColumnFamily.Opaque : ColumnFamily.Text,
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
     * A primary-key column as a walk's order item: the column's own
     * item — which carries its temporal kind when it has one — marked
     * never-null, because a primary key is.
     */
    public static tieBreakerItem(column: ColumnExpression, direction: SortDirection): OrderItemNode
    {
        const ordered = direction === SortDirection.Ascending ? column.asc() : column.desc();

        return { ...ordered.node, isNeverNull: true };
    }

    /**
     * Whether a key expression can never be NULL in the JOINED result:
     * an expression that declares itself never-null (a `coalesce` over
     * one never-null argument, a primary key), or a declared NOT NULL
     * column of a table source that no outer join makes nullable. A
     * named query's columns and every other expression are treated as
     * nullable — `coalesce()` is the way to promise otherwise.
     */
    public static isNeverNull(
        expression: ExpressionNode,
        isNeverNullExpression: boolean,
        sources: readonly SourceLike[],
        joinShape: KeysetJoinShape
    ): boolean
    {
        if (isNeverNullExpression)
        {
            return true;
        }

        if (expression.kind !== "column")
        {
            return false;
        }

        // Declared NOT NULL or not, the unmatched side of an outer join
        // is NULL in the result the walk compares.
        if (joinShape.isNullable(expression.table))
        {
            return false;
        }

        const definition = KeysetProjection.declaredColumnOf(expression, sources);

        return definition !== null && (definition.isNullable === false || definition.isPrimary);
    }

    /**
     * The crisp kind checks a decoded boundary passes before it is
     * bound: a temporal key's cell is the server's text (a string), a
     * boolean key's a boolean, a numeric key's a number, bigint or
     * string (`int8` and `numeric` arrive as strings by contract), a
     * text or enum key's a string; a key the walk cannot type — a
     * derived expression — is checked no further, and every key is
     * never-null by construction. A cell of the wrong kind is not a
     * cursor, and says nothing about which check it failed.
     */
    public static requireCellKinds(keys: readonly OrderItemNode[], cells: readonly DatabaseValue[], sources: readonly SourceLike[]): void
    {
        keys.forEach((key, index) =>
        {
            if (KeysetProjection.cellFitsKey(cells[index], key, sources) === false)
            {
                throw new InvalidCursorError();
            }
        });
    }

    private static cellFitsKey(cell: DatabaseValue, key: OrderItemNode, sources: readonly SourceLike[]): boolean
    {
        if (cell === null)
        {
            return false;
        }

        // A lone surrogate or a NUL is no key's value: no stored text holds one.
        if (typeof cell === "string" && (cell.isWellFormed() === false || cell.includes("\u0000")))
        {
            return false;
        }

        if (key.temporalKind !== null)
        {
            return typeof cell === "string";
        }

        switch (KeysetProjection.declaredColumnOf(key.expression, sources)?.family ?? null)
        {
            case ColumnFamily.Boolean:
                return typeof cell === "boolean";
            case ColumnFamily.Numeric:
                return typeof cell === "number" || typeof cell === "bigint" || typeof cell === "string";
            case ColumnFamily.Text:
            case ColumnFamily.Enum:
                return typeof cell === "string";
            default:
                return true;
        }
    }

    /** The declaration behind a column node, when its source is a declared table that has the column; `null` for anything else. */
    private static declaredColumnOf(expression: ExpressionNode, sources: readonly SourceLike[]): ColumnDefinition<ColumnState, ColumnFamily, string> | null
    {
        if (expression.kind !== "column")
        {
            return null;
        }

        const source = sources.find((candidate) => candidate.$alias === expression.table);

        if (source instanceof TableReference === false)
        {
            return null;
        }

        const tableSource = source as TableReference<string, never>;

        return tableSource.$definition.hasColumn(expression.property)
            ? tableSource.$definition.column(expression.property).definition
            : null;
    }

    /** A temporal key's boundary travels as the server's own text; every other key as the value the driver hands back. */
    private static boundaryExpressionOf(key: OrderItemNode): ExpressionNode
    {
        if (key.temporalKind === null)
        {
            return key.expression;
        }

        return { kind: "cast", expression: key.expression, targetType: SqlTypeNodeFactory.builtIn("text") };
    }
}
