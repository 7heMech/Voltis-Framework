import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import { InsertColumnsStep } from "@voltis/modules/Database/Query/Builders/InsertColumnsStep";
import { OnConflictArmBuilder } from "@voltis/modules/Database/Query/Builders/OnConflictArmBuilder";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { ReturningQuery } from "@voltis/modules/Database/Query/Builders/ReturningQuery";
import { StatementBuilder } from "@voltis/modules/Database/Query/Builders/StatementBuilder";
import { WriteValueBinder } from "@voltis/modules/Database/Query/Builders/Internal/WriteValueBinder";
import type { ColumnOfTarget, ReturningFamiliesOf, ReturningRowOf, SourceEntryOf, WritableColumnOfTarget, WriteTarget } from "@voltis/modules/Database/Query/Builders/Types/WriteScope";
import type { NoCiphertext } from "@voltis/modules/Database/Query/Expressions/Types/CiphertextMark";
import type { CompiledQuery } from "@voltis/modules/Database/Query/Execution/Types/CompiledQuery";
import type { DuplicateKeyGuard } from "@voltis/modules/Database/Query/Builders/Types/SelectQueryGuards";
import type { InsertStatementNode, SelectStatementNode, SetOperationNode, StatementNode } from "@voltis/modules/Database/Query/Ast/StatementNode";
import type { InsertValues } from "@voltis/modules/Database/Query/Builders/Types/WriteValues";
import type { OnConflictNode } from "@voltis/modules/Database/Query/Ast/WriteNode";
import type { QueryBuilderDependencies } from "@voltis/modules/Database/Query/Builders/Types/QueryBuilderDependencies";
import type { SourceFamilies } from "@voltis/modules/Database/Query/Builders/Types/QueryState";
import type { Selectable } from "@voltis/modules/Database/Query/Expressions/Types/Selectable";
import type { WithNode } from "@voltis/modules/Database/Query/Ast/SourceNode";

type InsertShape = {
    readonly node: InsertStatementNode;
    readonly referencedAliases: readonly string[];
};

/**
 * `insert(table)`: an immutable description of one insert — every
 * method returns a new builder, as the read builder does. `values()`
 * binds one row or many in one statement, `columns(...).from(select)`
 * is `insert … select`, the `onConflict` family reaches the upsert
 * arms, and `returning()` switches to the read terminals typed like a
 * select over the table. Write-natured: routed to the primary and
 * flagging sticky, exactly like the raw verb.
 */
export class InsertQueryBuilder<Target extends WriteTarget> extends StatementBuilder
{
    public readonly node: InsertStatementNode;

    private readonly target: Target;
    private readonly referencedAliases: readonly string[];

    public constructor(dependencies: QueryBuilderDependencies, target: Target, shape: InsertShape)
    {
        super(dependencies);
        this.target = target;
        this.node = shape.node;
        this.referencedAliases = shape.referencedAliases;
    }

    /**
     * The insert entry, shared by `insert(table)` and `with(...).insert(table)`: an empty
     * `insert into <target>` carrying the optional leading `with` chain — no columns, no rows
     * and no source until `values()` or `columns(...).from(select)` supplies one.
     */
    public static into<Target extends WriteTarget>(
        dependencies: QueryBuilderDependencies,
        target: Target,
        withNode: WithNode | null
    ): InsertQueryBuilder<Target>
    {
        return new InsertQueryBuilder(dependencies, target, {
            node: {
                kind: "insert",
                with: withNode,
                target: target.$toSourceNode(),
                columns: [],
                rows: null,
                select: null,
                onConflict: null,
                returning: null,
            },
            referencedAliases: [],
        });
    }

    /**
     * One row or many, typed by `$insert`: every column that appears in
     * any row is bound for every row, with `default` where a row omits
     * it — one statement, one round trip. Serial and defaulted columns
     * are optional and come back through `returning()`.
     */
    public values(
        rows: InsertValues<Target["$definitions"], never> | readonly InsertValues<Target["$definitions"], never>[]
    ): InsertQueryBuilder<Target>
    {
        this.requireNoSource("values()");

        const bound = WriteValueBinder.insertRows(this.target, Array.isArray(rows) ? rows : [rows], "values()");

        return this.derive({
            node: { ...this.node, columns: bound.columnNames, rows: bound.rows },
            referencedAliases: Expression.mergeAliases(this.referencedAliases, bound.referencedAliases),
        });
    }

    /** `insert (columns) select …`: the select's flat row must be exactly the listed columns, in order. */
    public columns<Columns extends readonly WritableColumnOfTarget<Target>[]>(...columns: Columns): InsertColumnsStep<Target, Columns>
    {
        this.requireNoSource("columns()");

        if (columns.length === 0)
        {
            throw new QueryBuildError("columns() needs at least one column");
        }

        for (const column of columns)
        {
            this.requireOwnColumn(column, "columns()");
            WriteValueBinder.requireWritable(this.target, column.$column, "columns()");
        }

        return new InsertColumnsStep(this, this.target, columns);
    }

    /**
     * The continuation of `columns(...).from(select)` — the step's, not
     * userland's, but public, so the guards hold HERE for every caller:
     * the insert has no rows yet, and no listed column is encrypted.
     */
    public withSelect(
        columnNames: readonly string[],
        select: SelectStatementNode | SetOperationNode,
        selectFreeAliases: readonly string[]
    ): InsertQueryBuilder<Target>
    {
        this.requireNoSource("columns(...).from(select)");
        this.requireUnencryptedColumns(columnNames);
        this.requireWritableColumns(columnNames);

        return this.derive({
            node: { ...this.node, columns: columnNames, select },
            referencedAliases: Expression.mergeAliases(this.referencedAliases, selectFreeAliases),
        });
    }

    /**
     * `on conflict (columns)` — the arm decides what happens: `doNothing()`,
     * `doUpdate({ set, where? })`, `doUpdateFromExcluded()`. An encrypted
     * column is refused as a target, at the type level and here: its
     * ciphertext is randomised per encryption, so a unique index over it
     * never sees two equal plaintexts collide and the arm would never fire.
     */
    public onConflict<Columns extends readonly (ColumnOfTarget<Target> & NoCiphertext)[]>(...columns: Columns): OnConflictArmBuilder<Target>
    {
        if (columns.length === 0)
        {
            throw new QueryBuildError("onConflict() needs at least one column — use onConflictDoNothing() for the bare form");
        }

        for (const column of columns)
        {
            this.requireOwnColumn(column, "onConflict()");
            this.requireUnencryptedConflictColumn(column);
        }

        return new OnConflictArmBuilder(this, this.target, {
            kind: "columns",
            columns: columns.map((column) => WriteValueBinder.columnNameOf(this.target, column.$column)),
        });
    }

    /** `on conflict on constraint name` — for a constraint the columns alone cannot name. */
    public onConflictOnConstraint(name: string): OnConflictArmBuilder<Target>
    {
        if (name.length === 0 || name.includes("\0"))
        {
            throw new QueryBuildError("onConflictOnConstraint() needs a non-empty constraint name without NUL characters");
        }

        return new OnConflictArmBuilder(this, this.target, { kind: "constraint", name });
    }

    /** The bare `on conflict do nothing` — any conflict, no target named. */
    public onConflictDoNothing(): InsertQueryBuilder<Target>
    {
        return this.withOnConflict({ kind: "on_conflict", target: null, action: { kind: "do_nothing" } }, []);
    }

    /** The continuation of an `on conflict` arm — the arm builder's, not userland's. */
    public withOnConflict(onConflict: OnConflictNode, referencedAliases: readonly string[]): InsertQueryBuilder<Target>
    {
        if (this.node.onConflict !== null)
        {
            throw new QueryBuildError("an insert takes one on conflict clause");
        }

        return this.derive({
            node: { ...this.node, onConflict },
            referencedAliases: Expression.mergeAliases(this.referencedAliases, referencedAliases),
        });
    }

    /** Switches to the read terminals: the whole row, or the listed items typed like a select over the table. */
    public returning(): ReturningQuery<Target["$row"], Target["$families"]>;
    public returning<Items extends readonly Selectable<Target["$alias"]>[]>(
        this: DuplicateKeyGuard<Items, InsertQueryBuilder<Target>>,
        ...items: Items
    ): ReturningQuery<ReturningRowOf<readonly [SourceEntryOf<Target>], Items>, ReturningFamiliesOf<readonly [SourceEntryOf<Target>], Items>>;
    public returning<Row extends object, Families extends SourceFamilies>(...items: readonly unknown[]): ReturningQuery<Row, Families>
    {
        this.requireSource();

        return ReturningQuery.over<Row, Families>(this.dependencies, this.node, this.target, items, () => this.requireSource());
    }

    /** Runs the insert; the affected row count. */
    public async execute(): Promise<number>
    {
        this.requireSource();

        const compiled = this.compile();
        const result = await this.dependencies.target.execute(compiled.statement, this.nature);

        return result.affectedCount ?? 0;
    }

    protected override compile(): CompiledQuery
    {
        return this.dependencies.services.grammar.compile(this.node);
    }

    protected override statementNode(): StatementNode
    {
        return this.node;
    }

    private derive(shape: InsertShape): InsertQueryBuilder<Target>
    {
        return new InsertQueryBuilder(this.dependencies, this.target, shape);
    }

    private requireSource(): void
    {
        if (this.node.rows === null && this.node.select === null)
        {
            throw new QueryBuildError("an insert needs values(...) or columns(...).from(select) before it can run");
        }
    }

    private requireNoSource(verb: string): void
    {
        if (this.node.rows !== null || this.node.select !== null)
        {
            throw new QueryBuildError(`${verb} — the insert already has its rows; pass every row in one values() call`);
        }
    }

    private requireOwnColumn(column: { readonly $table: string; readonly $column: string }, verb: string): void
    {
        if (column.$table !== this.target.$alias)
        {
            throw new QueryBuildError(`${verb} takes columns of '${this.target.$alias}' — received a column of '${column.$table}'`);
        }
    }

    /**
     * The runtime twin of the `NoCiphertext` mark on `onConflict()`, for
     * JavaScript callers: judged against the TARGET's declaration, so a
     * bare `{ $table, $column }` shape is judged like the column itself.
     */
    private requireUnencryptedConflictColumn(column: { readonly $column: string }): void
    {
        const declared = this.target.$columns.find((candidate) => candidate.$column === column.$column);

        if (declared !== undefined && declared.family === ColumnFamily.Encrypted)
        {
            throw new QueryBuildError(
                `onConflict() cannot target the encrypted column '${column.$column}' of '${this.target.$alias}' — ciphertext is ` +
                "randomised per encryption, so equal plaintexts never collide on a unique index and the arm would never fire; keep " +
                "a deterministic searchable column beside it, such as a keyed digest of the plaintext, and name that instead"
            );
        }
    }

    /** The runtime twin of `WritableKeys` for the select form: the listed SQL names map back through the declaration, and a generated column has no insert key. */
    private requireWritableColumns(columnNames: readonly string[]): void
    {
        const generatedColumn = this.target.$definition.columns.find(
            (column) => column.definition.isGenerated && columnNames.includes(column.columnName)
        );

        if (generatedColumn !== undefined)
        {
            throw new QueryBuildError(
                `columns(...).from(select) cannot set '${generatedColumn.propertyName}' of '${this.target.$alias}' — the database generates ` +
                "its value; omit the key and read it back with returning()"
            );
        }
    }

    /** The select's rows never pass through the execution boundary as values: whatever it produces lands in the column as it is. */
    private requireUnencryptedColumns(columnNames: readonly string[]): void
    {
        const encryptedColumn = this.target.$columns.find(
            (column) => column.family === ColumnFamily.Encrypted && columnNames.includes(WriteValueBinder.columnNameOf(this.target, column.$column))
        );

        if (encryptedColumn !== undefined)
        {
            throw new QueryBuildError(
                `columns(...).from(select) cannot fill the encrypted column '${encryptedColumn.$column}' — the select's rows are stored ` +
                "as the database computes them, never encrypted; insert the rows with values() instead"
            );
        }
    }
}
