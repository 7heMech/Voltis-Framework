import { KeysetFingerprint } from "@voltis/modules/Database/Query/Execution/Internal/KeysetFingerprint";
import { KeysetJoinShape } from "@voltis/modules/Database/Query/Execution/Internal/KeysetJoinShape";
import { KeysetPredicate } from "@voltis/modules/Database/Query/Execution/Internal/KeysetPredicate";
import { KeysetProjection } from "@voltis/modules/Database/Query/Execution/Internal/KeysetProjection";
import { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import { CursorDirectionError } from "@voltis/modules/Database/Errors/CursorDirectionError";
import { InvalidCursorError } from "@voltis/modules/Database/Errors/InvalidCursorError";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { QueryOptionValidator } from "@voltis/modules/Database/Query/Builders/Internal/QueryOptionValidator";
import { SortDirection } from "@voltis/modules/Database/Query/Ast/SortDirection";
import { StatementBuilder } from "@voltis/modules/Database/Query/Builders/StatementBuilder";
import { StatementNature } from "@voltis/modules/Database/Query/Builders/Internal/StatementNature";
import { TableReference } from "@voltis/modules/Database/Schema/TableReference";
import { CursorProtection } from "@voltis/modules/Pagination/Enums/CursorProtection";
import { OffsetPage } from "@voltis/modules/Pagination/OffsetPage";
import { Page } from "@voltis/modules/Pagination/Page";
import type { ColumnExpression } from "@voltis/modules/Database/Query/Expressions/Columns/ColumnExpression";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
import type { ExpressionNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";
import type { KeysetContext } from "@voltis/modules/Database/Query/Execution/Types/KeysetContext";
import type { OffsetPaginateOptions } from "@voltis/modules/Database/Query/Builders/Types/OffsetPaginateOptions";
import type { Cursor } from "@voltis/modules/Pagination/Types/Cursor";
import type { CursorBoundary } from "@voltis/modules/Database/Query/Execution/CursorCodec";
import type { CursorDirection } from "@voltis/modules/Database/Query/Execution/Types/CursorPayload";
import type { OrderItemNode, ProjectionItemNode } from "@voltis/modules/Database/Query/Ast/ProjectionNode";
import type { PaginateOptions } from "@voltis/modules/Database/Query/Builders/Types/PaginateOptions";
import type { SelectStatementNode } from "@voltis/modules/Database/Query/Ast/StatementNode";

/** One fetched page before its cursors are minted; `hasRowsBeyond` is the one-row over-fetch's answer in the direction walked. */
type FetchedPage = {
    readonly rows: readonly DatabaseRow[];
    readonly cells: readonly (readonly DatabaseValue[])[];
    readonly hasRowsBeyond: boolean;
};

/** A keyset walk's resolved ordering and the fingerprint its cursors are bound to. */
type KeysetWalk = {
    readonly ordering: readonly OrderItemNode[];
    readonly fingerprint: string;
};

/**
 * Keyset pagination over one select: the query's own `orderBy` IS the
 * keyset, the tie-breakers that make a row unique are appended unless
 * the ordering already ends in them — the base table's primary key,
 * then the primary key of every inner- or cross-joined table (a left
 * join must pin the joined key in its `on`; right, full and lateral
 * joins are refused — `KeysetJoinShape`) — every ordering
 * value rides a HIDDEN projection entry so the boundary row can be
 * read even when its column was never selected, and the page's cursors
 * are minted through the codec. A cursor is decoded BEFORE anything is
 * compiled or any connection touched, so an invalid one costs no
 * socket. `before` walks the reversed ordering and re-reverses the
 * page, so a backward page reads in the query's own order.
 *
 * Offset pagination rides the same class as the documented fallback,
 * under its own, weaker rule: an offset window compares no rows, so
 * its ordering needs to be deterministic, never NULL-free. `limit size
 * + 1` answers `hasNext` without a second statement, and `total` costs
 * a count only when asked for — refused when the query's `with` clause
 * writes, since the count would run the write a second time.
 */
export class KeysetPaginator
{
    private readonly context: KeysetContext;
    private readonly verb: string;
    private readonly visibleItems: readonly ProjectionItemNode[];

    public constructor(context: KeysetContext, verb: string)
    {
        this.context = context;
        this.verb = verb;
        this.visibleItems = KeysetProjection.visibleItems(context, verb);

        if (context.node.limit !== null || context.node.offset !== null)
        {
            throw new QueryBuildError(`${verb} owns the query's limit and offset — remove limit() / offset() from the query`);
        }
    }

    public async paginate(options: PaginateOptions): Promise<Page<DatabaseRow>>
    {
        const scope = options.scope === undefined ? null : QueryOptionValidator.requireNonEmptyText(options.scope, "scope");

        // The walk is judged before the cursor is decoded: a query the
        // keyset cannot walk fails on its shape, never on its token.
        const walk = this.resolveKeysetWalk(scope);
        const size = QueryOptionValidator.requirePositiveSafeInteger(options.size, "size");
        const codec = this.context.dependencies.services.cursorCodec;
        const protection = options.cursor === undefined
            ? codec.defaultProtection
            : QueryOptionValidator.requireMemberOf(CursorProtection, options.cursor, "cursor");

        if (options.after !== undefined && options.before !== undefined)
        {
            throw new QueryBuildError("paginate() takes after or before, never both — a page is walked in one direction");
        }

        const direction: CursorDirection = options.before === undefined ? "after" : "before";
        const isBackward = direction === "before";
        const token = options.after !== undefined
            ? QueryOptionValidator.requireCursorToken(options.after, "after")
            : options.before !== undefined
                ? QueryOptionValidator.requireCursorToken(options.before, "before")
                : null;
        const boundary = token === null ? null : await this.decodeBoundary(token, direction, protection, walk);
        const fetched = await this.fetch(size, boundary, isBackward, walk.ordering);

        // A backward walk read the page in reverse; the caller always
        // sees the query's own order.
        const rows = isBackward ? [...fetched.rows].reverse() : fetched.rows;
        const cells = isBackward ? [...fetched.cells].reverse() : fetched.cells;
        const firstCells = cells.at(0);
        const lastCells = cells.at(-1);
        const mint = (mintCells: readonly DatabaseValue[], mintDirection: CursorDirection, inclusive: boolean): Promise<Cursor> =>
            codec.encode({ cells: mintCells, direction: mintDirection, inclusive }, walk.fingerprint, protection);

        if (firstCells === undefined || lastCells === undefined)
        {
            // Empty through a cursor: the rows beyond the boundary
            // vanished between requests. The direction walked has
            // nothing; the page the cursor was minted on is the way
            // back — through an INCLUSIVE cursor, since the boundary
            // row itself is the first row of that page.
            if (boundary === null)
            {
                return new Page<DatabaseRow>({ items: rows, size, nextCursor: null, previousCursor: null });
            }

            return isBackward
                ? new Page<DatabaseRow>({ items: rows, size, nextCursor: await mint(boundary.cells, "after", true), previousCursor: null })
                : new Page<DatabaseRow>({ items: rows, size, nextCursor: null, previousCursor: await mint(boundary.cells, "before", true) });
        }

        // The direction walked is observed by the over-fetch; the
        // direction arrived from is inferred from the token — a token
        // means the page it was minted on existed.
        const hasNext = isBackward ? true : fetched.hasRowsBeyond;
        const hasPrevious = isBackward ? fetched.hasRowsBeyond : token !== null;

        return new Page<DatabaseRow>({
            items: rows,
            size,
            nextCursor: hasNext ? await mint(lastCells, "after", false) : null,
            previousCursor: hasPrevious ? await mint(firstCells, "before", false) : null,
        });
    }

    public async paginateByOffset(options: OffsetPaginateOptions, countRows: () => Promise<number>): Promise<OffsetPage<DatabaseRow>>
    {
        const ordering = this.resolveOffsetOrdering();
        const page = QueryOptionValidator.requirePositiveSafeInteger(options.page, "page");
        const size = QueryOptionValidator.requirePositiveSafeInteger(options.size, "size");
        const withTotal = options.withTotal ?? false;

        if (typeof withTotal !== "boolean")
        {
            throw new QueryBuildError(`withTotal takes a boolean — received ${String(withTotal)}`);
        }

        if (withTotal && StatementNature.of(this.context.node) === ConnectionSide.Write)
        {
            throw new QueryBuildError(
                `${this.verb} with withTotal runs the query twice, once for the page and once for its total, so the ` +
                `write in its with clause would run twice — run the write on its own first, with execute() or ` +
                `returning(), or leave withTotal off`
            );
        }

        const offset = (page - 1) * size;

        // The window runs to `page * size` — the position `to` reports
        // for a full page — so the END must be a safe integer, not
        // just the offset it starts from.
        if (Number.isSafeInteger(page * size) === false)
        {
            throw new QueryBuildError(`page ${page} at size ${size} lies past the safe-integer offset ceiling`);
        }

        const compiled = this.context.dependencies.services.grammar.compile({
            ...this.context.node,
            projection: this.visibleItems,
            orderBy: ordering,
            limit: size + 1,
            offset,
        }, { statementTime: this.context.dependencies.services.statementClock() });
        const result = await this.context.dependencies.target.execute(compiled.statement, StatementNature.of(this.context.node));
        const rows = await this.context.dependencies.services.assembler.assemble(result, compiled.projection);
        const total = withTotal ? await countRows() : null;

        return new OffsetPage<DatabaseRow>({ items: rows.slice(0, size), page, size, hasNext: rows.length > size, total });
    }

    /** The cursor's boundary, checked against the walk: as many values as the ordering, and minted for the option it was passed through. */
    private async decodeBoundary(
        token: string,
        direction: CursorDirection,
        protection: CursorProtection,
        walk: KeysetWalk
    ): Promise<CursorBoundary>
    {
        const boundary = await this.context.dependencies.services.cursorCodec.decode(token, walk.fingerprint, protection);

        // The fingerprint hashes the resolved ordering, so a token the
        // codec accepted carries as many cells as the walk has keys —
        // unless a plain (inspectable) token was edited. A bad token is
        // one detail-free answer, whichever check it failed.
        if (boundary.cells.length !== walk.ordering.length)
        {
            throw new InvalidCursorError();
        }

        KeysetProjection.requireCellKinds(walk.ordering, boundary.cells, this.context.sources);

        if (boundary.direction !== direction)
        {
            throw new CursorDirectionError(direction, boundary.direction);
        }

        return boundary;
    }

    private async fetch(
        size: number,
        boundary: CursorBoundary | null,
        isBackward: boolean,
        ordering: readonly OrderItemNode[]
    ): Promise<FetchedPage>
    {
        const walkOrdering = isBackward
            ? ordering.map((item): OrderItemNode => ({ ...item, direction: KeysetPaginator.flip(item.direction) }))
            : ordering;
        const keysetWhere = boundary === null ? null : KeysetPredicate.beyond(ordering, boundary.cells, isBackward, boundary.inclusive);
        const pageNode: SelectStatementNode = {
            ...this.context.node,
            projection: [...this.visibleItems, ...KeysetProjection.hiddenItems(ordering)],
            where: keysetWhere === null ? this.context.node.where : StatementBuilder.conjoin(this.context.node.where, keysetWhere),
            orderBy: walkOrdering,
            limit: size + 1,
            offset: null,
        };
        const compiled = this.context.dependencies.services.grammar.compile(pageNode, { statementTime: this.context.dependencies.services.statementClock() });
        const result = await this.context.dependencies.target.execute(compiled.statement, StatementNature.of(this.context.node));
        const assembled = await this.context.dependencies.services.assembler.assemble(result, compiled.projection);

        return {
            rows: assembled.slice(0, size),
            cells: result.rows.slice(0, size).map((driverRow) => KeysetProjection.keyCellsOf(driverRow, compiled)),
            hasRowsBeyond: result.rows.length > size,
        };
    }

    /**
     * The keyset walk's ordering: the declared ordering — every item
     * one that can never be NULL in the JOINED result — with the
     * tie-breakers appended unless it already ends in them. A distinct
     * query is refused: the hidden keyset columns the walk appends
     * would change what the distinct collapses, so the page would hold
     * rows the query itself would have merged.
     */
    private resolveKeysetWalk(scope: string | null): KeysetWalk
    {
        const node = this.context.node;

        if (node.distinct !== null)
        {
            throw new QueryBuildError(
                `${this.verb} cannot walk a distinct query — the hidden keyset columns it appends would change what the distinct collapses; ` +
                "de-duplicate inside a named query and walk over that"
            );
        }

        const joinShape = KeysetJoinShape.resolve(this.verb, node, this.context.sources);
        const declared = node.orderBy;

        for (const item of declared)
        {
            if (KeysetProjection.isNeverNull(item.expression, item.isNeverNull, this.context.sources, joinShape) === false)
            {
                throw new QueryBuildError(
                    `${this.verb} needs an ordering that can never be NULL — a keyset comparison against NULL loses rows silently; ` +
                    "order by a not-null column of a source no outer join makes nullable, or wrap the expression in coalesce()"
                );
            }
        }

        const tieBreakers = this.tieBreakerItems(
            [...this.basePrimaryKey(), ...joinShape.joinedTieBreakers],
            declared.at(-1)?.direction ?? SortDirection.Ascending
        );
        const ordering = this.withTieBreakers(declared, tieBreakers);

        return { ordering, fingerprint: KeysetFingerprint.of(node, ordering, scope) };
    }

    /**
     * The offset page's ordering: DETERMINISTIC, not never-null — an
     * offset window compares no rows, so a nullable tie-breaker is
     * fine and only a stable order between pages matters. Every table
     * source's primary key is appended, outer-joined tables included.
     * A plain distinct takes no tie-breakers: the server refuses an
     * ordering expression outside its select list, and the distinct
     * row is its own identity.
     */
    private resolveOffsetOrdering(): readonly OrderItemNode[]
    {
        const node = this.context.node;
        const declared = node.orderBy;
        const isPlainDistinct = node.distinct !== null && node.distinct.on.length === 0;
        const tieBreakerColumns = isPlainDistinct
            ? []
            : this.context.sources.flatMap((source) =>
                source instanceof TableReference ? (source as TableReference<string, never>).$primaryKey : []
            );
        const tieBreakers = this.tieBreakerItems(tieBreakerColumns, declared.at(-1)?.direction ?? SortDirection.Ascending);

        return this.withTieBreakers(declared, tieBreakers);
    }

    /** The declared ordering with the tie-breakers appended — unless it already ends in them; with no ordering at all, the tie-breakers alone. */
    private withTieBreakers(declared: readonly OrderItemNode[], tieBreakers: readonly OrderItemNode[]): readonly OrderItemNode[]
    {
        if (declared.length === 0)
        {
            if (tieBreakers.length === 0)
            {
                throw new QueryBuildError(`${this.verb} needs an ordering: order the query, or paginate a table source with a primary key`);
            }

            return tieBreakers;
        }

        if (tieBreakers.length === 0 || KeysetPaginator.endsWithOrdering(declared, tieBreakers))
        {
            return declared;
        }

        return [...declared, ...tieBreakers];
    }

    /** The first source's primary key, or none when that source is not a table with one. */
    private basePrimaryKey(): readonly ColumnExpression[]
    {
        const [source] = this.context.sources;

        return source instanceof TableReference ? (source as TableReference<string, never>).$primaryKey : [];
    }

    private tieBreakerItems(columns: readonly ColumnExpression[], direction: SortDirection): readonly OrderItemNode[]
    {
        return columns.map((column) => KeysetProjection.tieBreakerItem(column, direction));
    }

    private static endsWithOrdering(ordering: readonly OrderItemNode[], tieBreakers: readonly OrderItemNode[]): boolean
    {
        if (ordering.length < tieBreakers.length)
        {
            return false;
        }

        return ordering
            .slice(ordering.length - tieBreakers.length)
            .every((item, index) => KeysetPaginator.isSameColumn(item.expression, tieBreakers[index].expression));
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
