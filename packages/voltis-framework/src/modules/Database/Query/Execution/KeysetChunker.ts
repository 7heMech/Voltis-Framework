import { ChunkBoundary } from "#voltis/modules/Database/Types/ChunkBoundary";
import { ColumnFamily } from "#voltis/modules/Database/Schema/Types/ColumnFamily";
import { ConnectionSide } from "#voltis/modules/Database/Types/ConnectionSide";
import { Expression } from "#voltis/modules/Database/Query/Expressions/Expression";
import { KeysetJoinShape } from "#voltis/modules/Database/Query/Execution/Internal/KeysetJoinShape";
import { KeysetPredicate } from "#voltis/modules/Database/Query/Execution/Internal/KeysetPredicate";
import { KeysetProjection } from "#voltis/modules/Database/Query/Execution/Internal/KeysetProjection";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { QueryOptionValidator } from "#voltis/modules/Database/Query/Builders/Internal/QueryOptionValidator";
import { SortDirection } from "#voltis/modules/Database/Query/Ast/SortDirection";
import { StatementBuilder } from "#voltis/modules/Database/Query/Builders/StatementBuilder";
import { StatementNature } from "#voltis/modules/Database/Query/Builders/Internal/StatementNature";
import { TableReference } from "#voltis/modules/Database/Schema/TableReference";
import type { ColumnExpression } from "#voltis/modules/Database/Query/Expressions/Columns/ColumnExpression";
import type { DatabaseRow } from "#voltis/modules/Database/Types/DatabaseRow";
import type { DatabaseValue } from "#voltis/modules/Database/Types/DatabaseValue";
import type { ExpressionNode } from "#voltis/modules/Database/Query/Ast/ExpressionNode";
import type { KeysetContext } from "#voltis/modules/Database/Query/Execution/Types/KeysetContext";
import type { OrderItemNode, ProjectionItemNode } from "#voltis/modules/Database/Query/Ast/ProjectionNode";
import type { SelectStatementNode } from "#voltis/modules/Database/Query/Ast/StatementNode";

/** A column as `by` names it: the walked table's alias and the property. */
type KeyColumnName = {
    readonly $table: string;
    readonly $column: string;
};

/** A chunk walk's options after validation and defaulting. */
export type ResolvedChunkOptions = {
    readonly boundary: ChunkBoundary;
    readonly by: readonly KeyColumnName[] | null;
};

/** What one batch's fetch reports: the assembled rows and the last row's key tuple — the next batch's boundary. */
type FetchedBatch = {
    readonly rows: readonly DatabaseRow[];
    readonly lastCells: readonly DatabaseValue[] | null;
};

/**
 * Keyset batches that hold NO connection between batches: each batch
 * is a fresh statement — `where (keys) > (last keys) order by keys
 * limit size` — keyed by the source table's primary key, or by an
 * explicit tuple that ends in it, with the primary key of every
 * inner-joined table appended so a joined row stays unique. The walk
 * stops when a batch comes back shorter than its size.
 * `ChunkBoundary.Fixed` reads the largest key first and caps every
 * batch at it, so the walk terminates even when the consumer inserts
 * into the same table; the default open boundary picks up rows
 * appearing beyond the cursor as it goes.
 *
 * Refused at build time: a `with` clause that writes (every batch
 * sends the whole statement again, so the write would run once per
 * batch), a set operation or a `distinct` (neither has a stable
 * per-row key to walk), an ordering, limit or offset the walk owns
 * itself, a first source that is not a declared table with a primary
 * key, a `by` tuple that does not end in that primary key, an
 * encrypted key, any key that can be NULL, and a join shape the walk
 * cannot key (`KeysetJoinShape`).
 */
export class KeysetChunker
{
    private readonly context: KeysetContext;
    private readonly size: number;
    private readonly boundary: ChunkBoundary;
    private readonly keys: readonly ColumnExpression[];
    private readonly visibleItems: readonly ProjectionItemNode[];

    public constructor(context: KeysetContext, size: number, options: ResolvedChunkOptions)
    {
        this.context = context;
        this.size = size;
        this.boundary = options.boundary;
        this.requireReadOnlyQuery();
        this.visibleItems = KeysetProjection.visibleItems(context, "chunk()");
        this.keys = this.resolveKeys(options.by);
    }

    /** The per-call domains, judged at the builder method before anything runs: a `ChunkBoundary` member, and a non-empty list of columns for `by`. */
    public static resolveOptions(options: { readonly boundary?: ChunkBoundary; readonly by?: readonly KeyColumnName[] }): ResolvedChunkOptions
    {
        const boundary = options.boundary === undefined
            ? ChunkBoundary.Open
            : QueryOptionValidator.requireMemberOf(ChunkBoundary, options.boundary, "boundary");

        if (options.by === undefined)
        {
            return { boundary, by: null };
        }

        const isColumnList = Array.isArray(options.by)
            && options.by.length > 0
            && options.by.every((column) => typeof column === "object" && column !== null && typeof column.$table === "string" && typeof column.$column === "string");

        if (isColumnList === false)
        {
            throw new QueryBuildError("by takes a non-empty list of the walked table's columns — received something else");
        }

        return { boundary, by: options.by };
    }

    /** The iterator form: one batch per iteration until a batch comes back short. */
    public async *batches(): AsyncGenerator<readonly DatabaseRow[], void, undefined>
    {
        const cap = this.boundary === ChunkBoundary.Fixed ? await this.readBoundary() : null;

        // A fixed-boundary walk over a query matching no row has
        // nothing to cap and nothing to walk.
        if (this.boundary === ChunkBoundary.Fixed && cap === null)
        {
            return;
        }

        let lastCells: readonly DatabaseValue[] | null = null;

        for (;;)
        {
            const batch = await this.fetch(lastCells, cap);

            if (batch.rows.length > 0)
            {
                yield batch.rows;
            }

            if (batch.rows.length < this.size || batch.lastCells === null)
            {
                return;
            }

            lastCells = batch.lastCells;
        }
    }

    /** The callback form: stops when the callback returns `false`. */
    public async each(callback: (batch: readonly DatabaseRow[]) => Promise<boolean | void> | boolean | void): Promise<void>
    {
        for await (const batch of this.batches())
        {
            if ((await callback(batch)) === false)
            {
                return;
            }
        }
    }

    private async fetch(lastCells: readonly DatabaseValue[] | null, cap: readonly DatabaseValue[] | null): Promise<FetchedBatch>
    {
        const keyOrdering = this.keyOrdering();
        const conditions: ExpressionNode[] = [];

        if (lastCells !== null)
        {
            conditions.push(KeysetPredicate.beyond(keyOrdering, lastCells, false));
        }

        if (cap !== null)
        {
            conditions.push(KeysetPredicate.atOrBefore(keyOrdering, cap));
        }

        let where = this.context.node.where;

        for (const condition of conditions)
        {
            where = StatementBuilder.conjoin(where, condition);
        }

        const batchNode: SelectStatementNode = {
            ...this.context.node,
            projection: [...this.visibleItems, ...KeysetProjection.hiddenItems(keyOrdering)],
            where,
            orderBy: keyOrdering,
            limit: this.size,
            offset: null,
        };
        const compiled = this.context.dependencies.services.grammar.compile(batchNode, { statementTime: this.context.dependencies.services.statementClock() });
        const result = await this.context.dependencies.target.execute(compiled.statement, StatementNature.of(this.context.node));
        const rows = await this.context.dependencies.services.assembler.assemble(result, compiled.projection);
        const lastDriverRow = result.rows.at(-1);

        return {
            rows,
            lastCells: lastDriverRow === undefined ? null : KeysetProjection.keyCellsOf(lastDriverRow, compiled),
        };
    }

    /** The largest key tuple the query matches — one indexed statement; `null` when it matches no row. */
    private async readBoundary(): Promise<readonly DatabaseValue[] | null>
    {
        const boundaryNode: SelectStatementNode = {
            ...this.context.node,
            projection: KeysetProjection.hiddenItems(this.keyOrdering()),
            orderBy: this.keys.map((key) => KeysetProjection.tieBreakerItem(key, SortDirection.Descending)),
            limit: 1,
            offset: null,
        };
        const compiled = this.context.dependencies.services.grammar.compile(boundaryNode, { statementTime: this.context.dependencies.services.statementClock() });
        const result = await this.context.dependencies.target.execute(compiled.statement, StatementNature.of(this.context.node));
        const boundaryRow = result.rows.at(0);

        return boundaryRow === undefined ? null : KeysetProjection.keyCellsOf(boundaryRow, compiled);
    }

    /**
     * Refuses a query whose `with` clause writes: every batch — and a
     * fixed boundary's first read — sends the whole statement, so the
     * write would run once per statement rather than once. `stream()`
     * sends it once, through one cursor, so it is the way to read such a
     * query in pieces.
     */
    private requireReadOnlyQuery(): void
    {
        if (StatementNature.of(this.context.node) === ConnectionSide.Write)
        {
            throw new QueryBuildError(
                "chunk() runs the query once per batch, so the write in its with clause would run again with every " +
                "batch — stream() runs it once and hands its rows over in pieces; or run the write on its own " +
                "first, with execute() or returning(), and chunk a query that only reads; or, for a write in " +
                "every batch, make it in chunk()'s callback"
            );
        }
    }

    /** The walk's key tuple ascending — every key passed the never-null judgement, so the items say so. */
    private keyOrdering(): readonly OrderItemNode[]
    {
        return this.keys.map((key) => KeysetProjection.tieBreakerItem(key, SortDirection.Ascending));
    }

    private resolveKeys(by: ResolvedChunkOptions["by"]): readonly ColumnExpression[]
    {
        const node = this.context.node;

        if (node.distinct !== null)
        {
            throw new QueryBuildError("chunk() cannot walk a distinct query — a batch is keyed by the source's own rows, which a distinct collapses");
        }

        if (node.orderBy.length > 0 || node.limit !== null || node.offset !== null)
        {
            throw new QueryBuildError("chunk() owns the query's ordering, limit and offset — remove orderBy() / limit() / offset() from the query");
        }

        const [source] = this.context.sources;

        if (source instanceof TableReference === false)
        {
            throw new QueryBuildError("chunk() needs a declared table as the query's first source — its primary key is the walk's key");
        }

        const tableSource = source as TableReference<string, never>;
        const primaryKey = tableSource.$primaryKey;

        if (primaryKey.length === 0)
        {
            throw new QueryBuildError(`chunk() needs a primary key on '${tableSource.$name}' to walk by`);
        }

        const keys = by === null ? primaryKey : by.map((column) => KeysetChunker.ownColumnOf(tableSource, column));

        if (by !== null && KeysetChunker.endsWithPrimaryKey(keys, primaryKey) === false)
        {
            throw new QueryBuildError(
                "chunk({ by }) must end in the table's primary key — the builder cannot verify the uniqueness of other columns, " +
                "and a non-unique key skips rows silently"
            );
        }

        const joinShape = KeysetJoinShape.resolve("chunk()", node, this.context.sources);

        for (const key of keys)
        {
            if (key.family === ColumnFamily.Encrypted)
            {
                throw new QueryBuildError(
                    `chunk({ by }) cannot key on ${Expression.describeEncrypted(key)} — ciphertext has no meaningful order, so the walk ` +
                    "could neither order nor compare it"
                );
            }

            if (KeysetProjection.isNeverNull(key.node, false, this.context.sources, joinShape) === false)
            {
                throw new QueryBuildError(`chunk() cannot walk a key that can be NULL — '${key.$column}' is nullable; key on not-null columns`);
            }
        }

        // An inner join fans the base table's rows out; the joined
        // tables' primary keys make each joined row unique again.
        return [...keys, ...joinShape.joinedTieBreakers];
    }

    private static ownColumnOf(
        source: TableReference<string, never>,
        column: { readonly $table: string; readonly $column: string }
    ): ColumnExpression
    {
        if (column.$table !== source.$alias)
        {
            throw new QueryBuildError(`chunk({ by }) takes columns of '${source.$alias}' — received a column of '${column.$table}'`);
        }

        return source.$column(column.$column);
    }

    private static endsWithPrimaryKey(keys: readonly ColumnExpression[], primaryKey: readonly ColumnExpression[]): boolean
    {
        if (keys.length < primaryKey.length)
        {
            return false;
        }

        const tail = keys.slice(keys.length - primaryKey.length);

        return tail.every((key, index) => key.$column === primaryKey[index].$column);
    }
}
