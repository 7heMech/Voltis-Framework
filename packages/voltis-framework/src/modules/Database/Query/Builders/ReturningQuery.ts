import { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import { NamedQuery } from "@voltis/modules/Database/Query/Builders/NamedQuery";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { RecordNotFoundError } from "@voltis/modules/Database/Errors/RecordNotFoundError";
import { SelectionResolver } from "@voltis/modules/Database/Query/Builders/Internal/SelectionResolver";
import { SingleValueExtractor } from "@voltis/modules/Database/Internal/SingleValueExtractor";
import { StatementBuilder } from "@voltis/modules/Database/Query/Builders/StatementBuilder";
import type { CompiledQuery } from "@voltis/modules/Database/Query/Execution/Types/CompiledQuery";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";
import type { DriverQueryResult } from "@voltis/modules/Database/Types/DriverQueryResult";
import type { NamedQueryTable } from "@voltis/modules/Database/Query/Builders/Types/NamedQueryColumns";
import type { ProjectionEntry } from "@voltis/modules/Database/Query/Execution/Types/ProjectionEntry";
import type { QueryBuilderDependencies } from "@voltis/modules/Database/Query/Builders/Types/QueryBuilderDependencies";
import type { SelectedItem } from "@voltis/modules/Database/Query/Builders/Types/SelectedItem";
import type { SingleKeyGuard, SingleValueOf } from "@voltis/modules/Database/Query/Builders/Types/SelectQueryGuards";
import type { SourceFamilies } from "@voltis/modules/Database/Query/Builders/Types/QueryState";
import type { StatementNode, WriteStatementNode } from "@voltis/modules/Database/Query/Ast/StatementNode";
import type { WriteTarget } from "@voltis/modules/Database/Query/Builders/Types/WriteScope";

/**
 * What `returning()` switches a write into: the read terminals over
 * the rows the write hands back — `get()`, `first()`, `firstOrFail()`,
 * and `value()` / `pluck()` when exactly one column is returned — and
 * `as(name)`, which names the write as a data-modifying CTE for
 * `with()`. The grammar emits the `returning` clause itself; the raw
 * layer's append rule is never involved. The write's own execution
 * guard (the unrestricted-write refusal) still runs here before
 * compile, so `returning()` cannot slip past it; inspection never
 * trips it.
 */
export class ReturningQuery<Row extends object, Families extends SourceFamilies = SourceFamilies> extends StatementBuilder
{
    private constructor(
        dependencies: QueryBuilderDependencies,
        private readonly node: WriteStatementNode,
        private readonly items: readonly SelectedItem[],
        private readonly assertWriteSafeToExecute: () => void
    )
    {
        super(dependencies);
    }

    /**
     * The write with its returning clause: the target's own columns when
     * nothing is listed — never `*`, whose expansion would include joined
     * sources — or the listed items, resolved by the select rules.
     */
    public static over<Row extends object, Families extends SourceFamilies>(
        dependencies: QueryBuilderDependencies,
        node: WriteStatementNode,
        target: WriteTarget,
        listed: readonly unknown[],
        assertWriteSafeToExecute: () => void
    ): ReturningQuery<Row, Families>
    {
        const items: readonly SelectedItem[] = listed.length === 0
            ? target.$columns.map((column) => ({ key: column.$column, expression: column, hidden: false }))
            : SelectionResolver.resolve(listed, "returning()");

        SelectionResolver.requireDistinctKeys(items, "the returning list");

        return new ReturningQuery<Row, Families>(
            dependencies,
            { ...node, returning: items.map((item) => SelectionResolver.projectionItemOf(item)) },
            items,
            assertWriteSafeToExecute
        );
    }

    public async get(): Promise<readonly Row[]>
    {
        return await this.rows() as unknown as readonly Row[];
    }

    /** The first returned row; `null` when the write touched nothing. */
    public async first(): Promise<Row | null>
    {
        const rows = await this.rows();

        return (rows.at(0) ?? null) as unknown as Row | null;
    }

    /** `first()`, but no row is `RecordNotFoundError`. */
    public async firstOrFail(): Promise<Row>
    {
        const compiled = this.prepare();
        const rows = await this.assembled(compiled);
        const first = rows.at(0);

        if (first === undefined)
        {
            throw new RecordNotFoundError(compiled.statement.text);
        }

        return first as unknown as Row;
    }

    /** The one returned column of the first row — `returning(users.id).value()` is the typed answer to "insert and get the id". */
    public async value(this: SingleKeyGuard<Row, ReturningQuery<Row, Families>>): Promise<SingleValueOf<Row>>
    {
        const query = this as unknown as ReturningQuery<Row, Families>;
        const compiled = query.prepare();
        const entry = ReturningQuery.singleEntryOf(compiled);
        const result = await query.run(compiled);
        const cell = SingleValueExtractor.extract(result, compiled.statement.text);

        return await query.dependencies.services.assembler.assembleCell(cell, entry) as unknown as SingleValueOf<Row>;
    }

    /** The one returned column of every row. */
    public async pluck(this: SingleKeyGuard<Row, ReturningQuery<Row, Families>>): Promise<readonly SingleValueOf<Row>[]>
    {
        const query = this as unknown as ReturningQuery<Row, Families>;
        const compiled = query.prepare();
        const entry = ReturningQuery.singleEntryOf(compiled);
        const rows = await query.assembled(compiled);

        return rows.map((row) => row[entry.path[0]]) as unknown as readonly SingleValueOf<Row>[];
    }

    /**
     * Names the write as a data-modifying CTE — `with(moved).insert(…)`
     * over `delete(…).returning().as("moved")` — with one typed column
     * per returned key. It stands only inside `with()`: Postgres admits
     * a data-modifying statement in a `with` clause and nowhere else.
     * The write's execution guard runs here, since naming the write is
     * committing it to a statement that will run.
     */
    public as<Alias extends string>(alias: Alias): NamedQueryTable<Alias, Row, Families, never>
    {
        this.assertSafeToExecute();

        // The ONE lens cast beside `table()` and the select builder's
        // `as()`: the runtime object carries the column objects as own
        // properties; the type names them.
        return NamedQuery.over(alias, this.node, this.items, [], false) as unknown as NamedQueryTable<Alias, Row, Families, never>;
    }

    protected override compile(): CompiledQuery
    {
        return this.dependencies.services.grammar.compile(this.node);
    }

    protected override statementNode(): StatementNode
    {
        return this.node;
    }

    protected override get nature(): ConnectionSide
    {
        return ConnectionSide.Write;
    }

    protected override assertSafeToExecute(): void
    {
        this.assertWriteSafeToExecute();
    }

    private prepare(): CompiledQuery
    {
        this.assertSafeToExecute();

        return this.compile();
    }

    private async rows(): Promise<readonly DatabaseRow[]>
    {
        return await this.assembled(this.prepare());
    }

    private async assembled(compiled: CompiledQuery): Promise<readonly DatabaseRow[]>
    {
        const result = await this.run(compiled);
        return await this.dependencies.services.assembler.assemble(result, compiled.projection);
    }

    private async run(compiled: CompiledQuery): Promise<DriverQueryResult>
    {
        return await this.dependencies.target.execute(compiled.statement, this.nature);
    }

    private static singleEntryOf(compiled: CompiledQuery): ProjectionEntry
    {
        const entries = compiled.projection.visibleEntries();
        const [only] = entries;

        if (only === undefined || entries.length !== 1)
        {
            throw new QueryBuildError(`value() and pluck() need exactly one returned column — the statement returns ${entries.length}`);
        }

        return only;
    }
}
