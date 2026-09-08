import { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import { CursorCodec } from "@voltis/modules/Database/Query/Execution/CursorCodec";
import { KeysetPredicate } from "@voltis/modules/Database/Query/Execution/Internal/KeysetPredicate";
import { KeysetProjection } from "@voltis/modules/Database/Query/Execution/Internal/KeysetProjection";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { QueryOptionValidator } from "@voltis/modules/Database/Query/Builders/Internal/QueryOptionValidator";
import { SortDirection } from "@voltis/modules/Database/Query/Ast/SortDirection";
import { StatementBuilder } from "@voltis/modules/Database/Query/Builders/StatementBuilder";
import { TableReference } from "@voltis/modules/Database/Schema/TableReference";
import { CursorProtection } from "@voltis/modules/Database/Types/CursorProtection";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
import type { ExpressionNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";
import type { KeysetContext } from "@voltis/modules/Database/Query/Execution/Types/KeysetContext";
import type { OffsetPage } from "@voltis/modules/Database/Query/Builders/Types/OffsetPage";
import type { OffsetPaginateOptions } from "@voltis/modules/Database/Query/Builders/Types/OffsetPaginateOptions";
import type { OrderItemNode, ProjectionItemNode } from "@voltis/modules/Database/Query/Ast/ProjectionNode";
import type { Page } from "@voltis/modules/Database/Query/Builders/Types/Page";
import type { PaginateOptions } from "@voltis/modules/Database/Query/Builders/Types/PaginateOptions";
import type { SelectStatementNode } from "@voltis/modules/Database/Query/Ast/StatementNode";

/** One fetched page before its cursors are minted. */
type FetchedPage = {
    readonly rows: readonly DatabaseRow[];
    readonly cells: readonly (readonly DatabaseValue[])[];
    readonly hasMore: boolean;
};

/**
 * Keyset pagination over one select: the query's own `orderBy` IS the
 * keyset, the first source's primary key is appended as the final
 * tie-breaker unless the ordering already ends in it, every ordering
 * value rides a HIDDEN projection entry so the boundary row can be
 * read even when its column was never selected, and the page's cursors
 * are minted through the codec. A cursor is decoded BEFORE anything is
 * compiled or any connection touched, so an invalid one costs no
 * socket. `before` walks the reversed ordering and re-reverses the
 * page, so a backward page reads in the query's own order.
 *
 * Offset pagination rides the same class as the documented fallback:
 * `limit size + 1` answers `hasMore` without a second statement, and
 * `total` costs a count only when asked for.
 */
export class KeysetPaginator
{
    private readonly context: KeysetContext;
    private readonly ordering: readonly OrderItemNode[];
    private readonly fingerprint: string;
    private readonly visibleItems: readonly ProjectionItemNode[];

    public constructor(context: KeysetContext)
    {
        this.context = context;
        this.visibleItems = KeysetProjection.visibleItems(context, "paginate()");

        if (context.node.limit !== null || context.node.offset !== null)
        {
            throw new QueryBuildError("paginate() owns the query's limit and offset — remove limit() / offset() from the query");
        }

        this.ordering = this.resolveOrdering();
        this.fingerprint = CursorCodec.fingerprint(this.ordering);
    }

    public async paginate(options: PaginateOptions): Promise<Page<DatabaseRow>>
    {
        const size = QueryOptionValidator.requirePositiveSafeInteger(options.size, "size");
        const codec = this.context.dependencies.services.cursorCodec;
        const protection = options.cursor === undefined
            ? codec.defaultProtection
            : QueryOptionValidator.requireMemberOf(CursorProtection, options.cursor, "cursor");

        if (options.after !== undefined && options.before !== undefined)
        {
            throw new QueryBuildError("paginate() takes after or before, never both — a page is walked in one direction");
        }

        const isBackward = options.before !== undefined;
        const token = options.after !== undefined
            ? QueryOptionValidator.requireCursorToken(options.after, "after")
            : options.before !== undefined
                ? QueryOptionValidator.requireCursorToken(options.before, "before")
                : null;
        const boundaryCells = token === null ? null : await this.decodeBoundary(token, protection);
        const fetched = await this.fetch(size, boundaryCells, isBackward);

        // A backward walk read the page in reverse; the caller always
        // sees the query's own order.
        const rows = isBackward ? [...fetched.rows].reverse() : fetched.rows;
        const cells = isBackward ? [...fetched.cells].reverse() : fetched.cells;
        const firstCells = cells.at(0);
        const lastCells = cells.at(-1);

        if (firstCells === undefined || lastCells === undefined)
        {
            return { items: rows, hasMore: false, nextCursor: null, previousCursor: null };
        }

        const hasRowsAhead = isBackward ? true : fetched.hasMore;
        const hasRowsBehind = isBackward ? fetched.hasMore : token !== null;

        return {
            items: rows,
            hasMore: fetched.hasMore,
            nextCursor: hasRowsAhead ? await codec.encode(lastCells, "after", this.fingerprint, protection) : null,
            previousCursor: hasRowsBehind ? await codec.encode(firstCells, "before", this.fingerprint, protection) : null,
        };
    }

    public async paginateByOffset(options: OffsetPaginateOptions, countRows: () => Promise<number>): Promise<OffsetPage<DatabaseRow>>
    {
        const page = QueryOptionValidator.requirePositiveSafeInteger(options.page, "page");
        const size = QueryOptionValidator.requirePositiveSafeInteger(options.size, "size");
        const withTotal = options.withTotal ?? false;

        if (typeof withTotal !== "boolean")
        {
            throw new QueryBuildError(`withTotal takes a boolean — received ${String(withTotal)}`);
        }

        const offset = (page - 1) * size;

        if (Number.isSafeInteger(offset) === false)
        {
            throw new QueryBuildError(`page ${page} at size ${size} lies past the safe-integer offset ceiling`);
        }

        const compiled = this.context.dependencies.services.grammar.compile({
            ...this.context.node,
            projection: this.visibleItems,
            orderBy: this.ordering,
            limit: size + 1,
            offset,
        });
        const result = await this.context.dependencies.target.execute(compiled.statement, ConnectionSide.Read);
        const rows = await this.context.dependencies.services.assembler.assemble(result, compiled.projection);
        const total = withTotal ? await countRows() : null;

        return { items: rows.slice(0, size), page, size, hasMore: rows.length > size, total };
    }

    private async decodeBoundary(token: string, protection: CursorProtection): Promise<readonly DatabaseValue[]>
    {
        const boundary = await this.context.dependencies.services.cursorCodec.decode(token, this.fingerprint, protection);

        if (boundary.cells.length !== this.ordering.length)
        {
            throw new QueryBuildError("the cursor carries a different number of ordering values than the query orders by");
        }

        return boundary.cells;
    }

    private async fetch(size: number, boundaryCells: readonly DatabaseValue[] | null, isBackward: boolean): Promise<FetchedPage>
    {
        const walkOrdering = isBackward
            ? this.ordering.map((item): OrderItemNode => ({ ...item, direction: KeysetPaginator.flip(item.direction) }))
            : this.ordering;
        const keysetWhere = boundaryCells === null ? null : KeysetPredicate.beyond(this.ordering, boundaryCells, isBackward);
        const pageNode: SelectStatementNode = {
            ...this.context.node,
            projection: [...this.visibleItems, ...KeysetProjection.hiddenItems(this.ordering.map((item) => item.expression))],
            where: keysetWhere === null ? this.context.node.where : StatementBuilder.conjoin(this.context.node.where, keysetWhere),
            orderBy: walkOrdering,
            limit: size + 1,
            offset: null,
        };
        const compiled = this.context.dependencies.services.grammar.compile(pageNode);
        const result = await this.context.dependencies.target.execute(compiled.statement, ConnectionSide.Read);
        const assembled = await this.context.dependencies.services.assembler.assemble(result, compiled.projection);

        return {
            rows: assembled.slice(0, size),
            cells: result.rows.slice(0, size).map((driverRow) => KeysetProjection.keyCellsOf(driverRow, compiled)),
            hasMore: result.rows.length > size,
        };
    }

    /**
     * The query's ordering with the primary key appended as the
     * tie-breaker unless it already ends in one; with no ordering at
     * all, the primary key alone. Every item must be an expression
     * that can never be NULL, and a tie-breaker needs a table source.
     */
    private resolveOrdering(): readonly OrderItemNode[]
    {
        const declared = this.context.node.orderBy;

        for (const item of declared)
        {
            if (KeysetProjection.isNeverNull(item.expression, item.isNeverNull, this.context.sources) === false)
            {
                throw new QueryBuildError(
                    "paginate() needs an ordering that can never be NULL — a keyset comparison against NULL loses rows silently; " +
                    "order by a not-null column, or wrap the expression in coalesce()"
                );
            }
        }

        const primaryKey = this.primaryKeyItems(declared.at(-1)?.direction ?? SortDirection.Ascending);

        if (declared.length === 0)
        {
            if (primaryKey.length === 0)
            {
                throw new QueryBuildError("paginate() needs an ordering: order the query, or paginate a table source with a primary key");
            }

            return primaryKey;
        }

        if (primaryKey.length === 0 || KeysetPaginator.endsWithOrdering(declared, primaryKey))
        {
            return declared;
        }

        return [...declared, ...primaryKey];
    }

    /** The first source's primary key as order items in `direction`, or none when that source is not a table with one. */
    private primaryKeyItems(direction: SortDirection): readonly OrderItemNode[]
    {
        const [source] = this.context.sources;

        if (source instanceof TableReference === false)
        {
            return [];
        }

        return (source as TableReference<string, never>).$primaryKey.map((column): OrderItemNode => ({
            kind: "order_item",
            expression: column.node,
            direction,
            nulls: null,
            isNeverNull: true,
        }));
    }

    private static endsWithOrdering(ordering: readonly OrderItemNode[], primaryKey: readonly OrderItemNode[]): boolean
    {
        if (ordering.length < primaryKey.length)
        {
            return false;
        }

        return ordering
            .slice(ordering.length - primaryKey.length)
            .every((item, index) => KeysetPaginator.isSameColumn(item.expression, primaryKey[index].expression));
    }

    private static isSameColumn(left: ExpressionNode, right: ExpressionNode): boolean
    {
        return left.kind === "column" && right.kind === "column" && left.table === right.table && left.column === right.column;
    }

    private static flip(direction: SortDirection): SortDirection
    {
        return direction === SortDirection.Ascending ? SortDirection.Descending : SortDirection.Ascending;
    }
}
