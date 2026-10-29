import { AggregateName } from "@voltis/modules/Database/Query/Ast/AggregateName";
import { BinaryOperator } from "@voltis/modules/Database/Query/Ast/BinaryOperator";
import { ClosedVocabulary } from "@voltis/modules/Database/Query/Grammar/Internal/ClosedVocabulary";
import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { DatePartField } from "@voltis/modules/Database/Query/Ast/DatePartField";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import { FrameBoundKind } from "@voltis/modules/Database/Query/Ast/FrameBoundKind";
import { FrameMode } from "@voltis/modules/Database/Query/Ast/FrameMode";
import { JoinKind } from "@voltis/modules/Database/Query/Ast/JoinKind";
import { LockStrength } from "@voltis/modules/Database/Types/LockStrength";
import { LockWait } from "@voltis/modules/Database/Query/Ast/LockWait";
import { LogicalOperator } from "@voltis/modules/Database/Query/Ast/LogicalOperator";
import { MergeMatch } from "@voltis/modules/Database/Query/Ast/MergeMatch";
import { NodeEquality } from "@voltis/modules/Database/Query/Grammar/Internal/NodeEquality";
import { NullPlacement } from "@voltis/modules/Database/Query/Ast/NullPlacement";
import { ProjectionAliasing } from "@voltis/modules/Database/Query/Grammar/Types/ProjectionAliasing";
import { ProjectionMap } from "@voltis/modules/Database/Query/Execution/ProjectionMap";
import { ProjectionShape } from "@voltis/modules/Database/Query/Execution/Types/ProjectionShape";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { ScopeStack } from "@voltis/modules/Database/Query/Grammar/ScopeStack";
import { SetOperator } from "@voltis/modules/Database/Query/Ast/SetOperator";
import { SortDirection } from "@voltis/modules/Database/Query/Ast/SortDirection";
import { SqlFunctionName } from "@voltis/modules/Database/Query/Ast/SqlFunctionName";
import { SqlLexer } from "@voltis/modules/Database/Sql/SqlLexer";
import { StatementEmission } from "@voltis/modules/Database/Query/Grammar/Internal/StatementEmission";
import { TsQueryParser } from "@voltis/modules/Database/Query/Ast/TsQueryParser";
import { UnaryOperator } from "@voltis/modules/Database/Query/Ast/UnaryOperator";
import { VectorDistanceOperator } from "@voltis/modules/Database/Query/Ast/VectorDistanceOperator";
import { WindowFunctionName } from "@voltis/modules/Database/Query/Ast/WindowFunctionName";
import type {
    AggregateNode,
    AtTimeZoneNode,
    BetweenNode,
    BinaryNode,
    BindNode,
    CaseNode,
    CastNode,
    ColumnNode,
    ExistsNode,
    ExpressionNode,
    ExtractNode,
    FrameBoundNode,
    FrameNode,
    FunctionNode,
    InListNode,
    InSubqueryNode,
    JsonPathNode,
    LogicalNode,
    RowNode,
    SqlFragmentNode,
    SqlTypeNode,
    SubqueryNode,
    TsQueryNode,
    UnaryNode,
    VectorDistanceNode,
    WindowFunctionNode,
    WindowSpecNode,
} from "@voltis/modules/Database/Query/Ast/ExpressionNode";
import type { AssignmentNode, MergeArmNode, OnConflictNode } from "@voltis/modules/Database/Query/Ast/WriteNode";
import type { CompileOptions } from "@voltis/modules/Database/Query/Grammar/Types/CompileOptions";
import type { CompiledQuery } from "@voltis/modules/Database/Query/Execution/Types/CompiledQuery";
import type { CompiledStatement } from "@voltis/modules/Database/Types/CompiledStatement";
import type {
    DeleteStatementNode,
    ExplainStatementNode,
    InsertStatementNode,
    MergeStatementNode,
    SelectStatementNode,
    SetOperationNode,
    StatementNode,
    TruncateStatementNode,
    UpdateStatementNode,
    WriteStatementNode,
} from "@voltis/modules/Database/Query/Ast/StatementNode";
import type { EmittedItem, EmittedProjection } from "@voltis/modules/Database/Query/Grammar/Types/EmittedProjection";
import type { ExpressionEmitterTable, StatementEmitterTable } from "@voltis/modules/Database/Query/Grammar/Types/EmitterTables";
import type { FragmentSplicer } from "@voltis/modules/Database/Sql/FragmentSplicer";
import type { CteNode, JoinNode, SourceNode, SubquerySourceNode, TableSourceNode, ValuesSourceNode, WithNode } from "@voltis/modules/Database/Query/Ast/SourceNode";
import type { LockNode, NamedWindowNode, OrderItemNode, ProjectionItemNode } from "@voltis/modules/Database/Query/Ast/ProjectionNode";
import type { OutputColumn } from "@voltis/modules/Database/Query/Grammar/Types/OutputColumn";
import type { ProjectionSource } from "@voltis/modules/Database/Query/Execution/Types/ProjectionSource";
import type { QueryGrammar } from "@voltis/modules/Database/Query/Grammar/QueryGrammar";
import type { SpliceSink } from "@voltis/modules/Database/Sql/Types/SpliceSink";
import type { SqlDialect } from "@voltis/modules/Database/Sql/SqlDialect";
import type { Instant } from "@voltis/modules/DateTime/Instant";

/**
 * The Postgres grammar: every statement and expression node compiled to
 * SQL text plus ordered binds, through the dialect's placeholders and
 * single-segment identifier escaping — pure, no I/O.
 *
 * Three rules hold everywhere in this class. Every value binds: a
 * comparison argument, a list (one array bind), a JSON leaf's
 * comparand, a zone, a duration, a configuration, a limit — nothing a
 * developer supplies reaches the text. Every identifier escapes: tables,
 * aliases, columns, output aliases, user-defined type names. Every
 * keyword comes from a closed vocabulary: operators, function names,
 * join kinds, directions, lock strengths, frame bounds are emitted only
 * after they are found in their as-const set, so a node hand-built with
 * text outside a vocabulary fails here rather than becoming SQL.
 *
 * The statement the driver runs aliases its projection `c0`, `c1`, …
 * and returns the projection map that keys those aliases to output
 * paths; a statement nested inside another (a row source, a CTE, a
 * spliced builder) aliases by output key, so the enclosing statement
 * references `"busy"."email"`. `select *` is never emitted: a `null`
 * projection expands every declared column of every source, which is
 * what keeps the map's keys known and a joined query's names from
 * colliding.
 *
 * A `sql` fragment inside a statement is walked by the shared
 * `FragmentSplicer` over the same sink, so its binds continue the
 * statement's numbering exactly as a builder spliced into a tagged
 * template continues the template's.
 */
export class PostgresQueryGrammar implements QueryGrammar
{
    /** The alias a statement stands under when the grammar wraps it to count its rows. */
    private static readonly COUNT_WRAPPER_ALIAS = "voltis_count";

    /** Postgres names an `explain`'s one column `QUERY PLAN`; the driver already parses its `json` cell. */
    private static readonly EXPLAIN_COLUMN_NAME = "QUERY PLAN";

    private static readonly JOIN_KEYWORDS = {
        [JoinKind.Inner]: "inner join",
        [JoinKind.Left]: "left join",
        [JoinKind.Right]: "right join",
        [JoinKind.Full]: "full join",
        [JoinKind.Cross]: "cross join",
    } satisfies Record<JoinKind, string>;

    private static readonly LOCK_WAIT_SUFFIXES = {
        [LockWait.Wait]: "",
        [LockWait.NoWait]: " nowait",
        [LockWait.SkipLocked]: " skip locked",
    } satisfies Record<LockWait, string>;

    private static readonly UNARY_FORMS = {
        [UnaryOperator.Not]: "prefix",
        [UnaryOperator.Negate]: "prefix",
        [UnaryOperator.IsNull]: "postfix",
        [UnaryOperator.IsNotNull]: "postfix",
        [UnaryOperator.IsTrue]: "postfix",
        [UnaryOperator.IsFalse]: "postfix",
    } satisfies Record<UnaryOperator, "prefix" | "postfix">;

    /**
     * `extract` returns numeric. Whole date parts cast `::int` and
     * decode as a plain number; `epoch` is fractional seconds and would
     * overflow int4 past 2038, so it casts `::float8` instead. `second`
     * is fractional too and is TRUNCATED before its cast — see
     * {@link emitExtract}.
     */
    private static readonly EXTRACT_CASTS = {
        [DatePartField.Year]: "int",
        [DatePartField.Month]: "int",
        [DatePartField.Day]: "int",
        [DatePartField.Hour]: "int",
        [DatePartField.Minute]: "int",
        [DatePartField.Second]: "int",
        [DatePartField.DayOfWeek]: "int",
        [DatePartField.DayOfYear]: "int",
        [DatePartField.Week]: "int",
        [DatePartField.Quarter]: "int",
        [DatePartField.Epoch]: "float8",
    } satisfies Record<DatePartField, string>;

    /** The names a `window_function` node may carry: the window-only functions plus every aggregate. */
    private static readonly WINDOW_CALL_NAMES: ReadonlySet<string> = new Set([
        ...Object.values(WindowFunctionName),
        ...Object.values(AggregateName),
    ]);

    /**
     * Operator expressions are parenthesised as operands so the tree
     * decides their meaning. `exists` includes `not exists`, whose NOT
     * must stay inside a surrounding comparison, membership or cast.
     */
    private static readonly COMPOUND_KINDS: ReadonlySet<ExpressionNode["kind"]> = new Set<ExpressionNode["kind"]>([
        "binary",
        "unary",
        "logical",
        "between",
        "in_list",
        "in_subquery",
        "exists",
        "vector_distance",
        "json_path",
        "sql_fragment",
    ]);

    /** What a built-in type name in a cast may look like; a user-defined name is escaped as an identifier instead. */
    private static readonly BUILT_IN_TYPE_PATTERN = /^[a-z][a-z0-9_]*(?:\[\])?$/;

    private readonly statementEmitters: StatementEmitterTable = {
        select: (node, emission, aliasing) => this.emitSelect(node, emission, aliasing),
        set_operation: (node, emission, aliasing) => this.emitSetOperation(node, emission, aliasing),
        insert: (node, emission, aliasing) => this.emitInsert(node, emission, aliasing),
        update: (node, emission, aliasing) => this.emitUpdate(node, emission, aliasing),
        delete: (node, emission, aliasing) => this.emitDelete(node, emission, aliasing),
        merge: (node, emission, aliasing) => this.emitMerge(node, emission, aliasing),
        truncate: (node, emission) => this.emitTruncate(node, emission),
        explain: (node, emission) => this.emitExplain(node, emission),
    };

    private readonly expressionEmitters: ExpressionEmitterTable = {
        column: (node, emission) => this.emitColumn(node, emission),
        sql_type: (node, emission) => emission.write(this.typeText(node, emission)),
        bind: (node, emission) => this.emitBind(node, emission),
        default: (_node, emission) => emission.write("default"),
        statement_time: (_node, emission) => emission.bind(emission.requireStatementTime()),
        binary: (node, emission) => this.emitBinary(node, emission),
        unary: (node, emission) => this.emitUnary(node, emission),
        logical: (node, emission) => this.emitLogical(node, emission),
        function: (node, emission) => this.emitFunction(node, emission),
        aggregate: (node, emission) => this.emitAggregate(node, emission),
        window_function: (node, emission) => this.emitWindowFunction(node, emission),
        window_spec: (node) => PostgresQueryGrammar.refuseStructuralNode(node.kind),
        window_name: (node) => PostgresQueryGrammar.refuseStructuralNode(node.kind),
        frame: (node) => PostgresQueryGrammar.refuseStructuralNode(node.kind),
        frame_bound: (node) => PostgresQueryGrammar.refuseStructuralNode(node.kind),
        case: (node, emission) => this.emitCase(node, emission),
        cast: (node, emission) => this.emitCast(node, emission),
        subquery: (node, emission) => this.emitSubquery(node, emission),
        exists: (node, emission) => this.emitExists(node, emission),
        in_list: (node, emission) => this.emitInList(node, emission),
        in_subquery: (node, emission) => this.emitInSubquery(node, emission),
        between: (node, emission) => this.emitBetween(node, emission),
        row: (node, emission) => this.emitRow(node, emission),
        json_path: (node, emission) => this.emitJsonPath(node, emission),
        vector_distance: (node, emission) => this.emitVectorDistance(node, emission),
        tsquery: (node, emission) => this.emitTsQuery(node, emission),
        at_time_zone: (node, emission) => this.emitAtTimeZone(node, emission),
        extract: (node, emission) => this.emitExtract(node, emission),
        excluded: (node, emission) => this.emitExcluded(node.column, emission),
        merge_action: (_node, emission) => this.emitMergeAction(emission),
        sql_fragment: (node, emission) => this.emitSqlFragment(node, emission),
    };

    public constructor(
        public readonly dialect: SqlDialect,
        private readonly splicer: FragmentSplicer
    )
    {
    }

    public compile(statement: StatementNode, options: CompileOptions = {}): CompiledQuery
    {
        const sink = PostgresQueryGrammar.freshSink();
        const emission = new StatementEmission(sink, ScopeStack.restricted(options.outerScope ?? []), this.dialect, options.statementTime ?? null);
        const projection = this.emitStatement(statement, emission, ProjectionAliasing.Internal);

        this.requireParametersWithinLimit(sink.parameters.length);

        return { statement: this.finish(sink, statement), projection: PostgresQueryGrammar.toProjectionMap(projection) };
    }

    public compileCount(
        statement: SelectStatementNode | SetOperationNode,
        countArgument: ExpressionNode | null,
        options: CompileOptions = {}
    ): CompiledQuery
    {
        return this.compile(PostgresQueryGrammar.countStatementFor(statement, countArgument), options);
    }

    public compileExists(
        statement: SelectStatementNode | SetOperationNode,
        negated: boolean,
        options: CompileOptions = {}
    ): CompiledQuery
    {
        return this.compile(PostgresQueryGrammar.existsStatementFor(statement, negated), options);
    }

    public compileExpression(expression: ExpressionNode, options: CompileOptions = {}): CompiledStatement
    {
        const sink = PostgresQueryGrammar.freshSink();
        const scopes = options.outerScope === undefined ? ScopeStack.unrestricted() : ScopeStack.restricted(options.outerScope);

        this.emitExpression(expression, new StatementEmission(sink, scopes, this.dialect, options.statementTime ?? null));

        return { text: sink.textPieces.join(""), parameters: sink.parameters };
    }

    /**
     * Writes a statement into a sink another statement is filling — a
     * builder spliced into a tagged template — with the time its writes
     * stamp, when it stamps one.
     */
    public spliceStatement(statement: StatementNode, sink: SpliceSink, statementTime: Instant | null = null): void
    {
        this.emitStatement(statement, new StatementEmission(sink, ScopeStack.unrestricted(), this.dialect, statementTime), ProjectionAliasing.OutputKey);
    }

    public spliceExpression(expression: ExpressionNode, sink: SpliceSink): void
    {
        const emission = new StatementEmission(sink, ScopeStack.unrestricted(), this.dialect);

        // Raw fragments can carry SQL clauses and deliberately inline.
        // Structured expressions are operands of unknown surrounding SQL:
        // their operators must stay grouped, including OR beside a tenant filter.
        if (expression.kind === "sql_fragment")
        {
            this.emitExpression(expression, emission);
            return;
        }

        this.emitOperand(expression, "sql_fragment", emission);
    }

    public spliceSource(source: SourceNode, sink: SpliceSink): void
    {
        this.emitSource(source, new StatementEmission(sink, ScopeStack.unrestricted(), this.dialect));
    }

    // ------------------------------------------------------------------
    // Statements
    // ------------------------------------------------------------------

    private emitStatement(node: StatementNode, emission: StatementEmission, aliasing: ProjectionAliasing): EmittedProjection
    {
        if (Object.hasOwn(this.statementEmitters, node.kind) === false)
        {
            throw new QueryBuildError(`unknown statement node kind '${String(node.kind)}'`);
        }

        // The table is keyed exhaustively by kind; the lookup loses the
        // correlation between the key and its node type.
        const emit = this.statementEmitters[node.kind] as (
            node: StatementNode,
            emission: StatementEmission,
            aliasing: ProjectionAliasing
        ) => EmittedProjection;

        return emit(node, emission, aliasing);
    }

    /**
     * A statement standing inside another, under `position`: aliased by
     * output key, its projection of no interest to the enclosing map. Its
     * own WITH clause may not write: Postgres runs an INSERT, UPDATE,
     * DELETE or MERGE in a WITH clause only at the top of a statement and
     * refuses one anywhere else (SQLSTATE 0A000), so it is refused here,
     * before any SQL.
     *
     * TODO(VOLT-605): lift such a clause to the top of the outermost
     * statement and reference it by name, rather than refuse it.
     */
    private emitNestedStatement(
        statement: SelectStatementNode | SetOperationNode | WriteStatementNode,
        emission: StatementEmission,
        position: string
    ): void
    {
        if (PostgresQueryGrammar.withClauseWrites(statement))
        {
            throw new QueryBuildError(
                `${position} cannot carry a WITH clause that writes — Postgres runs an INSERT, UPDATE, DELETE or MERGE in a WITH ` +
                "clause only at the top of a statement; declare it with with() on the statement that holds this one, as " +
                "with(changed).from(changed) or with(changed).insert(target)"
            );
        }

        this.emitStatement(statement, emission, ProjectionAliasing.OutputKey);
    }

    private emitSelect(node: SelectStatementNode, emission: StatementEmission, aliasing: ProjectionAliasing): EmittedProjection
    {
        if (node.from === null && node.joins.length > 0)
        {
            throw new QueryBuildError("a join needs a from source to join to");
        }

        const frame = ScopeStack.frame({
            aliases: PostgresQueryGrammar.sourceAliasesOf(node),
            ctes: node.with?.ctes ?? [],
            windowNames: node.windows.map((window) => window.name),
        });

        return emission.scopes.within(frame, () =>
        {
            this.emitWithClause(node.with, emission);
            emission.write("select");
            this.emitDistinct(node, emission);

            const projection = this.emitProjection(node, emission, aliasing);

            if (node.from !== null)
            {
                emission.write(" from ");
                this.emitSource(node.from, emission);

                for (const join of node.joins)
                {
                    this.emitJoin(join, emission);
                }
            }

            this.emitWhere(node.where, emission);
            this.emitGroupBy(node.groupBy, emission);
            this.emitHaving(node.having, emission);
            this.emitNamedWindows(node.windows, emission);
            this.emitOrderBy(node.orderBy, emission);
            this.emitLimitAndOffset(node.limit, node.offset, emission);
            this.emitLock(node.lock, emission);

            return projection;
        });
    }

    /**
     * Each side parenthesised; the compound's ordering names the left
     * side's output columns, because a set operation has no sources of
     * its own — an order expression is matched structurally against the
     * left select list and emitted as that item's alias.
     */
    private emitSetOperation(node: SetOperationNode, emission: StatementEmission, aliasing: ProjectionAliasing): EmittedProjection
    {
        const frame = ScopeStack.frame({ ctes: node.with?.ctes ?? [] });

        // A side's WITH clause that writes is not at the top of the
        // statement, and Postgres refuses it there; nothing above a
        // side can declare it instead. TODO(VOLT-605): lift it to the
        // compound's top rather than refuse it.
        if (PostgresQueryGrammar.withClauseWrites(node.left) || PostgresQueryGrammar.withClauseWrites(node.right))
        {
            throw new QueryBuildError(
                "a set operation's side cannot carry a WITH clause that writes — Postgres runs an INSERT, UPDATE, DELETE or " +
                "MERGE in a WITH clause only at the top of a statement; run the write as a statement of its own"
            );
        }

        return emission.scopes.within(frame, () =>
        {
            this.emitWithClause(node.with, emission);
            emission.write("(");

            const left = this.emitStatement(node.left, emission, aliasing);

            emission.write(`) ${ClosedVocabulary.require(SetOperator, node.operator, "set operator")} (`);
            this.emitStatement(node.right, emission, aliasing);
            emission.write(")");
            this.emitCompoundOrderBy(node.orderBy, left.items, emission);
            this.emitLimitAndOffset(node.limit, node.offset, emission);

            return left;
        });
    }

    private emitInsert(node: InsertStatementNode, emission: StatementEmission, aliasing: ProjectionAliasing): EmittedProjection
    {
        if (node.columns.length === 0)
        {
            throw new QueryBuildError("an insert needs at least one column");
        }

        if ((node.rows === null) === (node.select === null))
        {
            throw new QueryBuildError("an insert takes exactly one of a value list or a select");
        }

        const frame = ScopeStack.frame({ aliases: [node.target.alias], ctes: node.with?.ctes ?? [] });

        return emission.scopes.within(frame, () =>
        {
            this.emitWithClause(node.with, emission);
            emission.write("insert into ");
            this.emitTableSource(node.target, emission);
            emission.write(" (");
            this.emitIdentifierList(node.columns, emission);
            emission.write(")");

            if (node.rows !== null)
            {
                this.emitInsertRows(node.rows, node.columns.length, emission);
            }
            else if (node.select !== null)
            {
                emission.write(" ");
                this.emitNestedStatement(node.select, emission, "an insert's select");
            }

            this.emitOnConflict(node.onConflict, node.target.alias, emission);

            return this.emitReturning(node.returning, emission, aliasing);
        });
    }

    private emitInsertRows(rows: readonly (readonly ExpressionNode[])[], columnCount: number, emission: StatementEmission): void
    {
        if (rows.length === 0)
        {
            throw new QueryBuildError("an insert needs at least one row");
        }

        emission.write(" values ");
        this.emitSeparated(rows, ", ", (row) =>
        {
            if (row.length !== columnCount)
            {
                throw new QueryBuildError(`an insert row holds ${row.length} value(s) for ${columnCount} column(s)`);
            }

            emission.write("(");
            this.emitSeparated(row, ", ", (cell) => this.emitExpression(cell, emission), emission);
            emission.write(")");
        }, emission);
    }

    private emitOnConflict(onConflict: OnConflictNode | null, targetAlias: string, emission: StatementEmission): void
    {
        if (onConflict === null)
        {
            return;
        }

        emission.write(" on conflict");

        if (onConflict.target !== null)
        {
            if (onConflict.target.kind === "columns")
            {
                if (onConflict.target.columns.length === 0)
                {
                    throw new QueryBuildError("an on conflict target needs at least one column");
                }

                emission.write(" (");
                this.emitIdentifierList(onConflict.target.columns, emission);
                emission.write(")");
            }
            else if (onConflict.target.kind === "constraint")
            {
                emission.write(" on constraint ");
                emission.writeIdentifier(onConflict.target.name);
            }
            else
            {
                PostgresQueryGrammar.unknownMember(onConflict.target, "on conflict target");
            }
        }

        if (onConflict.action.kind === "do_nothing")
        {
            emission.write(" do nothing");
            return;
        }

        if (onConflict.action.kind === "do_update")
        {
            if (onConflict.target === null)
            {
                throw new QueryBuildError("on conflict … do update needs a conflict target — the columns or the constraint the conflict arises on");
            }

            const updateAction = onConflict.action;

            emission.scopes.within(ScopeStack.frame({ aliases: [targetAlias], allowsExcluded: true }), () =>
            {
                emission.write(" do update set ");
                this.emitAssignments(updateAction.assignments, emission);
                this.emitWhere(updateAction.where, emission);
            });

            return;
        }

        PostgresQueryGrammar.unknownMember(onConflict.action, "on conflict action");
    }

    private emitUpdate(node: UpdateStatementNode, emission: StatementEmission, aliasing: ProjectionAliasing): EmittedProjection
    {
        const frame = ScopeStack.frame({
            aliases: [node.target.alias, ...node.from.map((source) => source.alias)],
            ctes: node.with?.ctes ?? [],
        });

        return emission.scopes.within(frame, () =>
        {
            this.emitWithClause(node.with, emission);
            emission.write("update ");
            this.emitTableSource(node.target, emission);
            emission.write(" set ");
            this.emitAssignments(node.assignments, emission);

            if (node.from.length > 0)
            {
                emission.write(" from ");
                this.emitSeparated(node.from, ", ", (source) => this.emitSource(source, emission), emission);
            }

            this.emitWhere(node.where, emission);

            return this.emitReturning(node.returning, emission, aliasing);
        });
    }

    private emitDelete(node: DeleteStatementNode, emission: StatementEmission, aliasing: ProjectionAliasing): EmittedProjection
    {
        const frame = ScopeStack.frame({
            aliases: [node.target.alias, ...node.using.map((source) => source.alias)],
            ctes: node.with?.ctes ?? [],
        });

        return emission.scopes.within(frame, () =>
        {
            this.emitWithClause(node.with, emission);
            emission.write("delete from ");
            this.emitTableSource(node.target, emission);

            if (node.using.length > 0)
            {
                emission.write(" using ");
                this.emitSeparated(node.using, ", ", (source) => this.emitSource(source, emission), emission);
            }

            this.emitWhere(node.where, emission);

            return this.emitReturning(node.returning, emission, aliasing);
        });
    }

    private emitMerge(node: MergeStatementNode, emission: StatementEmission, aliasing: ProjectionAliasing): EmittedProjection
    {
        if (node.arms.length === 0)
        {
            throw new QueryBuildError("a merge needs at least one when arm");
        }

        const frame = ScopeStack.frame({
            aliases: [node.target.alias, node.source.alias],
            ctes: node.with?.ctes ?? [],
        });

        return emission.scopes.within(frame, () =>
        {
            this.emitWithClause(node.with, emission);
            emission.write("merge into ");
            this.emitTableSource(node.target, emission);
            emission.write(" using ");
            this.emitSource(node.source, emission);
            emission.write(" on ");
            this.emitExpression(node.on, emission);

            for (const arm of node.arms)
            {
                this.emitMergeArm(arm, emission);
            }

            return emission.scopes.within(
                ScopeStack.frame({ allowsMergeAction: true }),
                () => this.emitReturning(node.returning, emission, aliasing)
            );
        });
    }

    private emitMergeArm(arm: MergeArmNode, emission: StatementEmission): void
    {
        emission.write(` when ${ClosedVocabulary.require(MergeMatch, arm.match, "merge match")}`);

        if (arm.condition !== null)
        {
            emission.write(" and ");
            this.emitExpression(arm.condition, emission);
        }

        emission.write(" then ");

        if (arm.action.kind === "update")
        {
            emission.write("update set ");
            this.emitAssignments(arm.action.assignments, emission);
            return;
        }

        if (arm.action.kind === "insert")
        {
            this.emitMergeInsertAction(arm.action.columns, arm.action.values, emission);
            return;
        }

        if (arm.action.kind === "delete")
        {
            emission.write("delete");
            return;
        }

        if (arm.action.kind === "do_nothing")
        {
            emission.write("do nothing");
            return;
        }

        PostgresQueryGrammar.unknownMember(arm.action, "merge action");
    }

    private emitMergeInsertAction(columns: readonly string[], values: readonly ExpressionNode[], emission: StatementEmission): void
    {
        if (columns.length === 0)
        {
            if (values.length > 0)
            {
                throw new QueryBuildError("a merge insert with values needs the columns they belong to");
            }

            emission.write("insert default values");
            return;
        }

        if (values.length !== columns.length)
        {
            throw new QueryBuildError(`a merge insert holds ${values.length} value(s) for ${columns.length} column(s)`);
        }

        emission.write("insert (");
        this.emitIdentifierList(columns, emission);
        emission.write(") values (");
        this.emitSeparated(values, ", ", (value) => this.emitExpression(value, emission), emission);
        emission.write(")");
    }

    private emitTruncate(node: TruncateStatementNode, emission: StatementEmission): EmittedProjection
    {
        if (node.tables.length === 0)
        {
            throw new QueryBuildError("a truncate needs at least one table");
        }

        emission.write("truncate table ");
        this.emitSeparated(node.tables, ", ", (table) => emission.write(this.qualifiedTableName(table, emission)), emission);

        if (node.restartIdentity)
        {
            emission.write(" restart identity");
        }

        if (node.cascade)
        {
            emission.write(" cascade");
        }

        return { shape: ProjectionShape.Flat, items: [], sources: [] };
    }

    private emitExplain(node: ExplainStatementNode, emission: StatementEmission): EmittedProjection
    {
        const options = [
            "format json",
            ...(node.analyze ? ["analyze"] : []),
            ...(node.buffers ? ["buffers"] : []),
            ...(node.verbose ? ["verbose"] : []),
        ];

        emission.write(`explain (${options.join(", ")}) `);
        this.emitStatement(node.statement, emission, ProjectionAliasing.OutputKey);

        return {
            shape: ProjectionShape.Flat,
            items: [{
                node: null,
                alias: PostgresQueryGrammar.EXPLAIN_COLUMN_NAME,
                path: ["plan"],
                family: ColumnFamily.Jsonb,
                decode: DeclaredDecode.None,
                hidden: false,
            }],
            sources: [],
        };
    }

    // ------------------------------------------------------------------
    // Clauses
    // ------------------------------------------------------------------

    private emitWithClause(withNode: WithNode | null, emission: StatementEmission): void
    {
        if (withNode === null)
        {
            return;
        }

        if (withNode.ctes.length === 0)
        {
            throw new QueryBuildError("a with clause needs at least one named query");
        }

        emission.write(withNode.recursive ? "with recursive " : "with ");
        this.emitSeparated(withNode.ctes, ", ", (cte) =>
        {
            emission.writeIdentifier(cte.name);

            if (cte.columnNames !== null)
            {
                emission.write("(");
                this.emitIdentifierList(cte.columnNames, emission);
                emission.write(")");
            }

            emission.write(" as (");
            this.emitNestedStatement(cte.statement, emission, `the with-clause member '${cte.name}'`);
            emission.write(")");
        }, emission);
        emission.write(" ");
    }

    private emitDistinct(node: SelectStatementNode, emission: StatementEmission): void
    {
        if (node.distinct === null)
        {
            return;
        }

        if (node.distinct.on.length === 0)
        {
            emission.write(" distinct");
            return;
        }

        PostgresQueryGrammar.requireDistinctOnOrdering(node.distinct.on, node.orderBy);
        emission.write(" distinct on (");
        this.emitSeparated(node.distinct.on, ", ", (expression) => this.emitExpression(expression, emission), emission);
        emission.write(")");
    }

    /**
     * Postgres requires the `distinct on` expressions to be the leading
     * `order by` expressions (`42P10` otherwise), so an ordering, when
     * there is one, must begin with every distinct-on expression — in
     * any order among themselves — before anything else. Refused here,
     * before the server answers.
     */
    private static requireDistinctOnOrdering(distinctOn: readonly ExpressionNode[], orderBy: readonly OrderItemNode[]): void
    {
        if (orderBy.length === 0)
        {
            return;
        }

        const remaining = [...distinctOn];

        for (const orderItem of orderBy.slice(0, distinctOn.length))
        {
            const matchIndex = remaining.findIndex((expression) => NodeEquality.equal(expression, orderItem.expression));

            if (matchIndex === -1)
            {
                throw new QueryBuildError(
                    "distinctOn() needs the ordering to begin with the same expressions — " +
                    "order by the distinct-on columns first, then anything else"
                );
            }

            remaining.splice(matchIndex, 1);
        }

        if (remaining.length > 0)
        {
            throw new QueryBuildError(
                "distinctOn() needs the ordering to begin with the same expressions — " +
                "every distinct-on column must lead the order by"
            );
        }
    }

    private emitProjection(node: SelectStatementNode, emission: StatementEmission, aliasing: ProjectionAliasing): EmittedProjection
    {
        emission.write(" ");

        if (node.projection === null)
        {
            return this.emitExpandedProjection(node, emission, aliasing);
        }

        if (node.projection.length === 0)
        {
            throw new QueryBuildError("a select needs at least one item");
        }

        const items = node.projection.map((item, index) => PostgresQueryGrammar.emittedItemFor(item, index, aliasing));

        this.emitProjectionItems(items, emission);

        return { shape: ProjectionShape.Flat, items, sources: [] };
    }

    /**
     * The `null` projection: every declared column of every source,
     * never `*`. One source keeps the flat row; a joined query nests by
     * source alias, and each source records the aliases of its key
     * cells (the primary key, or every column) for the nested-null rule.
     */
    private emitExpandedProjection(node: SelectStatementNode, emission: StatementEmission, aliasing: ProjectionAliasing): EmittedProjection
    {
        if (node.from === null)
        {
            throw new QueryBuildError("a select with no source needs an explicit projection");
        }

        const isNested = node.joins.length > 0;
        const sources = [node.from, ...node.joins.map((join) => join.source)];
        const nullability = PostgresQueryGrammar.sourceNullabilityOf(node);
        const items: EmittedItem[] = [];
        const projectionSources: ProjectionSource[] = [];

        sources.forEach((source, sourceIndex) =>
        {
            const columns = this.outputColumnsOf(source, emission);
            const aliasesByKey = new Map<string, string>();

            for (const column of columns)
            {
                const alias = PostgresQueryGrammar.aliasFor(aliasing, items.length, column.key);

                aliasesByKey.set(column.key, alias);
                items.push({
                    node: { kind: "column", table: source.alias, column: column.sqlName, property: column.key },
                    alias,
                    path: isNested ? [source.alias, column.key] : [column.key],
                    family: column.family,
                    decode: column.decode,
                    hidden: false,
                    ...(column.encryption === undefined ? {} : { encryption: column.encryption }),
                    ...(column.dimensions === undefined ? {} : { dimensions: column.dimensions }),
                });
            }

            if (isNested)
            {
                projectionSources.push({
                    alias: source.alias,
                    nullable: nullability[sourceIndex] === true,
                    keyAliases: PostgresQueryGrammar.keyPropertiesOf(source, columns).map((property) =>
                    {
                        const alias = aliasesByKey.get(property);

                        if (alias === undefined)
                        {
                            throw new QueryBuildError(`source '${source.alias}' declares a primary key over '${property}', which is not one of its columns`);
                        }

                        return alias;
                    }),
                });
            }
        });

        if (items.length === 0)
        {
            throw new QueryBuildError("the sources declare no columns to select");
        }

        this.emitProjectionItems(items, emission);

        return { shape: isNested ? ProjectionShape.Nested : ProjectionShape.Flat, items, sources: projectionSources };
    }

    private emitProjectionItems(items: readonly EmittedItem[], emission: StatementEmission): void
    {
        this.emitSeparated(items, ", ", (item) =>
        {
            if (item.node === null)
            {
                throw new QueryBuildError(`the projected item '${item.alias}' has no expression to emit`);
            }

            this.emitExpression(item.node, emission);
            emission.write(" as ");
            emission.writeIdentifier(item.alias);
        }, emission);
    }

    private emitReturning(items: readonly ProjectionItemNode[] | null, emission: StatementEmission, aliasing: ProjectionAliasing): EmittedProjection
    {
        if (items === null)
        {
            return { shape: ProjectionShape.Flat, items: [], sources: [] };
        }

        if (items.length === 0)
        {
            throw new QueryBuildError("returning needs at least one item");
        }

        const emitted = items.map((item, index) => PostgresQueryGrammar.emittedItemFor(item, index, aliasing));

        emission.write(" returning ");
        this.emitProjectionItems(emitted, emission);

        return { shape: ProjectionShape.Flat, items: emitted, sources: [] };
    }

    private emitSource(source: SourceNode, emission: StatementEmission): void
    {
        switch (source.kind)
        {
            case "table":
                this.emitTableSource(source, emission);
                return;
            case "subquery_source":
                // A named query declared by an enclosing `with` is
                // referenced by name; anywhere else it inlines.
                if (this.declaredCteFor(source, emission) !== null)
                {
                    emission.writeIdentifier(source.alias);
                    return;
                }

                if (PostgresQueryGrammar.isRead(source.statement) === false)
                {
                    throw new QueryBuildError(
                        `the named query '${source.alias}' is a data-modifying statement — it stands only in a with clause; declare it with with()`
                    );
                }

                emission.write("(");
                this.emitNestedStatement(source.statement, emission, `the named query '${source.alias}'`);
                emission.write(") as ");
                emission.writeIdentifier(source.alias);
                return;
            case "values":
                this.emitValuesSource(source, emission);
                return;
            default:
                PostgresQueryGrammar.unknownMember(source, "source");
        }
    }

    private emitTableSource(table: TableSourceNode, emission: StatementEmission): void
    {
        emission.write(this.qualifiedTableName(table, emission));

        if (table.alias !== table.name)
        {
            emission.write(` as ${emission.identifier(table.alias)}`);
        }
    }

    /** `(values ($1::text, $2::int4), …) as "s"("sku", "qty")` — every cell cast to its column's type so the server can type the list under binds. */
    private emitValuesSource(source: ValuesSourceNode, emission: StatementEmission): void
    {
        if (source.columns.length === 0)
        {
            throw new QueryBuildError("a values source needs at least one column");
        }

        if (source.rows.length === 0)
        {
            throw new QueryBuildError("a values source needs at least one row");
        }

        emission.write("(values ");
        this.emitSeparated(source.rows, ", ", (row) =>
        {
            if (row.length !== source.columns.length)
            {
                throw new QueryBuildError(`a values row holds ${row.length} cell(s) for ${source.columns.length} column(s)`);
            }

            emission.write("(");
            this.emitSeparated(row, ", ", (cell, cellIndex) => this.emitTypedCell(cell, source.columns[cellIndex].type, emission), emission);
            emission.write(")");
        }, emission);
        emission.write(") as ");
        emission.writeIdentifier(source.alias);
        emission.write("(");
        this.emitIdentifierList(source.columns.map((column) => column.name), emission);
        emission.write(")");
    }

    /** A cell of a values list under its column's cast — a bind takes the column's type as its own; anything else is cast after emission. */
    private emitTypedCell(cell: ExpressionNode, type: SqlTypeNode, emission: StatementEmission): void
    {
        if (cell.kind === "bind")
        {
            emission.bind(cell.value);
        }
        else
        {
            this.emitOperand(cell, "cast", emission);
        }

        emission.write(`::${this.typeText(type, emission)}`);
    }

    private emitJoin(join: JoinNode, emission: StatementEmission): void
    {
        const keyword = PostgresQueryGrammar.keywordFor(PostgresQueryGrammar.JOIN_KEYWORDS, join.joinKind, "join kind");

        emission.write(` ${keyword}`);

        if (join.lateral)
        {
            emission.write(" lateral");
        }

        emission.write(" ");
        this.emitSource(join.source, emission);

        if (join.joinKind === JoinKind.Cross)
        {
            if (join.on !== null)
            {
                throw new QueryBuildError("a cross join takes no on condition");
            }

            return;
        }

        emission.write(" on ");

        if (join.on === null)
        {
            if (join.lateral === false)
            {
                throw new QueryBuildError(`a ${keyword} needs an on condition`);
            }

            // The lateral idiom: the subquery already correlates on the
            // sources before it, so the join condition is vacuous.
            emission.write("true");
            return;
        }

        this.emitExpression(join.on, emission);
    }

    private emitWhere(where: ExpressionNode | null, emission: StatementEmission): void
    {
        if (where === null)
        {
            return;
        }

        emission.write(" where ");
        this.emitExpression(where, emission);
    }

    private emitGroupBy(groupBy: readonly ExpressionNode[], emission: StatementEmission): void
    {
        if (groupBy.length === 0)
        {
            return;
        }

        emission.write(" group by ");
        this.emitSeparated(groupBy, ", ", (expression) => this.emitExpression(expression, emission), emission);
    }

    private emitHaving(having: ExpressionNode | null, emission: StatementEmission): void
    {
        if (having === null)
        {
            return;
        }

        emission.write(" having ");
        this.emitExpression(having, emission);
    }

    private emitNamedWindows(windows: readonly NamedWindowNode[], emission: StatementEmission): void
    {
        if (windows.length === 0)
        {
            return;
        }

        emission.write(" window ");
        this.emitSeparated(windows, ", ", (window) =>
        {
            emission.writeIdentifier(window.name);
            emission.write(" as ");
            this.emitWindowSpec(window.spec, emission);
        }, emission);
    }

    private emitOrderBy(orderBy: readonly OrderItemNode[], emission: StatementEmission): void
    {
        if (orderBy.length === 0)
        {
            return;
        }

        emission.write(" order by ");
        this.emitSeparated(orderBy, ", ", (item) => this.emitOrderItem(item, emission), emission);
    }

    private emitOrderItem(item: OrderItemNode, emission: StatementEmission): void
    {
        this.emitExpression(item.expression, emission);
        this.emitOrderSuffix(item, emission);
    }

    private emitOrderSuffix(item: OrderItemNode, emission: StatementEmission): void
    {
        emission.write(` ${ClosedVocabulary.require(SortDirection, item.direction, "sort direction")}`);

        if (item.nulls !== null)
        {
            emission.write(` ${ClosedVocabulary.require(NullPlacement, item.nulls, "null placement")}`);
        }
    }

    private emitCompoundOrderBy(orderBy: readonly OrderItemNode[], leftItems: readonly EmittedItem[], emission: StatementEmission): void
    {
        if (orderBy.length === 0)
        {
            return;
        }

        emission.write(" order by ");
        this.emitSeparated(orderBy, ", ", (item) =>
        {
            const match = leftItems.find((emitted) => emitted.node !== null && NodeEquality.equal(emitted.node, item.expression));

            if (match === undefined)
            {
                throw new QueryBuildError(
                    "ordering a set operation needs one of its selected columns — the compound has no sources of its own"
                );
            }

            emission.writeIdentifier(match.alias);
            this.emitOrderSuffix(item, emission);
        }, emission);
    }

    private emitLimitAndOffset(limit: number | null, offset: number | null, emission: StatementEmission): void
    {
        if (limit !== null)
        {
            emission.write(" limit ");
            emission.bind(limit);
        }

        if (offset !== null)
        {
            emission.write(" offset ");
            emission.bind(offset);
        }
    }

    private emitLock(lock: LockNode | null, emission: StatementEmission): void
    {
        if (lock === null)
        {
            return;
        }

        emission.write(` for ${ClosedVocabulary.require(LockStrength, lock.strength, "lock strength")}`);
        emission.recordDeclaredLock(lock.strength);

        if (lock.of.length > 0)
        {
            emission.write(" of ");
            this.emitSeparated(lock.of, ", ", (alias) =>
            {
                emission.scopes.requireVisible(alias);
                emission.writeIdentifier(alias);
            }, emission);
        }

        emission.write(PostgresQueryGrammar.keywordFor(PostgresQueryGrammar.LOCK_WAIT_SUFFIXES, lock.wait, "lock wait mode"));
    }

    private emitAssignments(assignments: readonly AssignmentNode[], emission: StatementEmission): void
    {
        if (assignments.length === 0)
        {
            throw new QueryBuildError("a set clause needs at least one assignment");
        }

        this.emitSeparated(assignments, ", ", (assignment) =>
        {
            emission.writeIdentifier(assignment.column);
            emission.write(" = ");
            this.emitExpression(assignment.value, emission);
        }, emission);
    }

    private emitIdentifierList(names: readonly string[], emission: StatementEmission): void
    {
        this.emitSeparated(names, ", ", (name) => emission.writeIdentifier(name), emission);
    }

    // ------------------------------------------------------------------
    // Expressions
    // ------------------------------------------------------------------

    private emitExpression(node: ExpressionNode, emission: StatementEmission): void
    {
        if (Object.hasOwn(this.expressionEmitters, node.kind) === false)
        {
            throw new QueryBuildError(`unknown expression node kind '${String(node.kind)}'`);
        }

        // The table is keyed exhaustively by kind; the lookup loses the
        // correlation between the key and its node type.
        const emit = this.expressionEmitters[node.kind] as (node: ExpressionNode, emission: StatementEmission) => void;

        emit(node, emission);
    }

    /**
     * An operand of an operator: parenthesised when it is an operator
     * expression itself, so the tree's structure — not the precedence
     * table — decides the meaning. A logical node's operands need it
     * only when they are logical or opaque themselves: every other
     * operator binds tighter than `and` / `or`, and `a = $1 and b = $2`
     * reads as written.
     */
    private emitOperand(node: ExpressionNode, parentKind: ExpressionNode["kind"], emission: StatementEmission): void
    {
        const needsParentheses = PostgresQueryGrammar.COMPOUND_KINDS.has(node.kind)
            && (parentKind !== "logical" || node.kind === "logical" || node.kind === "sql_fragment");

        if (needsParentheses)
        {
            emission.write("(");
            this.emitExpression(node, emission);
            emission.write(")");
            return;
        }

        this.emitExpression(node, emission);
    }

    private emitColumn(node: ColumnNode, emission: StatementEmission): void
    {
        emission.scopes.requireVisible(node.table);
        emission.write(`${emission.identifier(node.table)}.${emission.identifier(node.column)}`);
    }

    private emitBind(node: BindNode, emission: StatementEmission): void
    {
        emission.bind(node.value);

        if (node.encryption !== undefined)
        {
            emission.recordEncryptedParameter(node.encryption);
        }

        if (node.castTo !== null)
        {
            emission.write(`::${this.typeText(node.castTo, emission)}`);
        }
    }

    private emitBinary(node: BinaryNode, emission: StatementEmission): void
    {
        this.emitOperand(node.left, node.kind, emission);
        emission.write(` ${ClosedVocabulary.require(BinaryOperator, node.operator, "binary operator")} `);
        this.emitOperand(node.right, node.kind, emission);
    }

    private emitUnary(node: UnaryNode, emission: StatementEmission): void
    {
        const operator = ClosedVocabulary.require(UnaryOperator, node.operator, "unary operator");
        const form = PostgresQueryGrammar.keywordFor(PostgresQueryGrammar.UNARY_FORMS, operator, "unary operator");

        if (form === "prefix")
        {
            emission.write(operator === UnaryOperator.Negate ? "-" : `${operator} `);
            this.emitOperand(node.operand, node.kind, emission);
            return;
        }

        this.emitOperand(node.operand, node.kind, emission);
        emission.write(` ${operator}`);
    }

    private emitLogical(node: LogicalNode, emission: StatementEmission): void
    {
        if (node.operands.length === 0)
        {
            throw new QueryBuildError("a logical combination needs at least one operand");
        }

        const operator = ClosedVocabulary.require(LogicalOperator, node.operator, "logical operator");

        this.emitSeparated(node.operands, ` ${operator} `, (operand) => this.emitOperand(operand, node.kind, emission), emission);
    }

    private emitFunction(node: FunctionNode, emission: StatementEmission): void
    {
        const name = ClosedVocabulary.require(SqlFunctionName, node.name, "function name");

        // `current_date` is a keyword function: no parentheses, ever.
        if (name === SqlFunctionName.CurrentDate)
        {
            if (node.arguments.length > 0)
            {
                throw new QueryBuildError("current_date takes no arguments");
            }

            emission.write(name);
            return;
        }

        emission.write(`${name}(`);
        this.emitSeparated(node.arguments, ", ", (argument) => this.emitExpression(argument, emission), emission);
        emission.write(")");
    }

    private emitAggregate(node: AggregateNode, emission: StatementEmission): void
    {
        const name = ClosedVocabulary.require(AggregateName, node.name, "aggregate name");

        emission.write(`${name}(`);

        if (node.arguments.length === 0)
        {
            if (name !== AggregateName.Count)
            {
                throw new QueryBuildError(`${name}() needs an argument`);
            }

            emission.write("*");
        }
        else
        {
            if (node.distinct)
            {
                emission.write("distinct ");
            }

            this.emitSeparated(node.arguments, ", ", (argument) => this.emitExpression(argument, emission), emission);
        }

        emission.write(")");
        this.emitFilter(node.filter, emission);
    }

    private emitFilter(filter: ExpressionNode | null, emission: StatementEmission): void
    {
        if (filter === null)
        {
            return;
        }

        emission.write(" filter (where ");
        this.emitExpression(filter, emission);
        emission.write(")");
    }

    private emitWindowFunction(node: WindowFunctionNode, emission: StatementEmission): void
    {
        if (PostgresQueryGrammar.WINDOW_CALL_NAMES.has(node.name) === false)
        {
            throw new QueryBuildError(`'${String(node.name)}' is not a window function or aggregate the grammar can emit`);
        }

        if (node.over === null)
        {
            throw new QueryBuildError(
                `${node.name}() is a window call and needs .over(...) — a window specification, or a window declared on the query`
            );
        }

        emission.write(`${node.name}(`);

        if (node.arguments.length === 0 && node.name === AggregateName.Count)
        {
            // The star form, as the aggregate emits it — `count()` is not a call the server accepts.
            emission.write("*");
        }
        else
        {
            this.emitSeparated(node.arguments, ", ", (argument) => this.emitExpression(argument, emission), emission);
        }

        emission.write(")");
        this.emitFilter(node.filter, emission);
        emission.write(" over ");

        if (node.over.kind === "window_name")
        {
            if (emission.scopes.isWindowName(node.over.name) === false)
            {
                throw new QueryBuildError(`the query declares no window called '${node.over.name}' — declare it with .window(name, spec)`);
            }

            emission.writeIdentifier(node.over.name);
            return;
        }

        this.emitWindowSpec(node.over, emission);
    }

    private emitWindowSpec(spec: WindowSpecNode, emission: StatementEmission): void
    {
        let isFirstPart = true;
        const startPart = (): void =>
        {
            if (isFirstPart === false)
            {
                emission.write(" ");
            }

            isFirstPart = false;
        };

        emission.write("(");

        if (spec.partitionBy.length > 0)
        {
            startPart();
            emission.write("partition by ");
            this.emitSeparated(spec.partitionBy, ", ", (expression) => this.emitExpression(expression, emission), emission);
        }

        if (spec.orderBy.length > 0)
        {
            startPart();
            emission.write("order by ");
            this.emitSeparated(spec.orderBy, ", ", (item) => this.emitOrderItem(item, emission), emission);
        }

        if (spec.frame !== null)
        {
            startPart();
            this.emitFrame(spec.frame, emission);
        }

        emission.write(")");
    }

    private emitFrame(frame: FrameNode, emission: StatementEmission): void
    {
        emission.write(`${ClosedVocabulary.require(FrameMode, frame.mode, "frame mode")} `);

        if (frame.end === null)
        {
            this.emitFrameBound(frame.start, emission);
            return;
        }

        emission.write("between ");
        this.emitFrameBound(frame.start, emission);
        emission.write(" and ");
        this.emitFrameBound(frame.end, emission);
    }

    private emitFrameBound(bound: FrameBoundNode, emission: StatementEmission): void
    {
        const kind = ClosedVocabulary.require(FrameBoundKind, bound.bound, "frame bound");
        const takesOffset = kind === FrameBoundKind.Preceding || kind === FrameBoundKind.Following;

        if (takesOffset)
        {
            if (bound.offset === null)
            {
                throw new QueryBuildError(`a '${kind}' frame bound needs an offset`);
            }

            emission.bind(bound.offset);
            emission.write(` ${kind}`);
            return;
        }

        if (bound.offset !== null)
        {
            throw new QueryBuildError(`a '${kind}' frame bound takes no offset`);
        }

        emission.write(kind);
    }

    private emitCase(node: CaseNode, emission: StatementEmission): void
    {
        if (node.branches.length === 0)
        {
            throw new QueryBuildError("a case expression needs at least one when branch");
        }

        emission.write("case");

        for (const branch of node.branches)
        {
            emission.write(" when ");
            this.emitExpression(branch.condition, emission);
            emission.write(" then ");
            this.emitExpression(branch.result, emission);
        }

        if (node.otherwise !== null)
        {
            emission.write(" else ");
            this.emitExpression(node.otherwise, emission);
        }

        emission.write(" end");
    }

    private emitCast(node: CastNode, emission: StatementEmission): void
    {
        this.emitOperand(node.expression, node.kind, emission);
        emission.write(`::${this.typeText(node.targetType, emission)}`);
    }

    private emitSubquery(node: SubqueryNode, emission: StatementEmission): void
    {
        emission.write("(");
        this.emitNestedStatement(node.statement, emission, "a subquery");
        emission.write(")");
    }

    private emitExists(node: ExistsNode, emission: StatementEmission): void
    {
        emission.write(node.negated ? "not exists (" : "exists (");
        this.emitNestedStatement(node.statement, emission, "an exists() subquery");
        emission.write(")");
    }

    /** `x = any($n)` / `x <> all($n)` — the whole list is one array bind, cast by its family. */
    private emitInList(node: InListNode, emission: StatementEmission): void
    {
        this.emitOperand(node.expression, node.kind, emission);
        emission.write(node.negated ? " <> all(" : " = any(");
        this.emitBind(node.list, emission);
        emission.write(")");
    }

    private emitInSubquery(node: InSubqueryNode, emission: StatementEmission): void
    {
        this.emitOperand(node.expression, node.kind, emission);
        emission.write(node.negated ? " not in (" : " in (");
        this.emitNestedStatement(node.statement, emission, "an in() subquery");
        emission.write(")");
    }

    private emitBetween(node: BetweenNode, emission: StatementEmission): void
    {
        this.emitOperand(node.expression, node.kind, emission);
        emission.write(node.negated ? " not between " : " between ");
        this.emitOperand(node.low, node.kind, emission);
        emission.write(" and ");
        this.emitOperand(node.high, node.kind, emission);
    }

    private emitRow(node: RowNode, emission: StatementEmission): void
    {
        if (node.items.length === 0)
        {
            throw new QueryBuildError("a row constructor needs at least one item");
        }

        emission.write("(");
        this.emitSeparated(node.items, ", ", (item) => this.emitExpression(item, emission), emission);
        emission.write(")");
    }

    /** One key descends with `->` / `->>`, several with `#>` / `#>>`; the keys bind as text, never spliced. */
    private emitJsonPath(node: JsonPathNode, emission: StatementEmission): void
    {
        if (node.path.length === 0)
        {
            throw new QueryBuildError("a JSON path needs at least one key");
        }

        this.emitOperand(node.expression, node.kind, emission);

        if (node.path.length === 1)
        {
            emission.write(node.asText ? " ->> " : " -> ");
            emission.bind(node.path[0]);
            emission.write("::text");
            return;
        }

        emission.write(node.asText ? " #>> " : " #> ");
        emission.bind(node.path);
        emission.write("::text[]");
    }

    private emitVectorDistance(node: VectorDistanceNode, emission: StatementEmission): void
    {
        this.emitOperand(node.left, node.kind, emission);
        emission.write(` ${ClosedVocabulary.require(VectorDistanceOperator, node.operator, "vector distance operator")} `);
        this.emitOperand(node.right, node.kind, emission);
    }

    /** `parser($config::regconfig, text)`; without a configuration the server's default applies. */
    private emitTsQuery(node: TsQueryNode, emission: StatementEmission): void
    {
        emission.write(`${ClosedVocabulary.require(TsQueryParser, node.parser, "text search parser")}(`);

        if (node.configuration !== null)
        {
            emission.bind(node.configuration);
            emission.write("::regconfig, ");
        }

        this.emitExpression(node.text, emission);
        emission.write(")");
    }

    private emitAtTimeZone(node: AtTimeZoneNode, emission: StatementEmission): void
    {
        emission.write("(");
        this.emitExpression(node.expression, emission);
        emission.write(" at time zone ");
        emission.bind(node.zone);
        emission.write(")");
    }

    /**
     * `extract(second …)` answers FRACTIONAL numeric, and a numeric
     * cast to int ROUNDS: a timestamp at `.6` would answer the next
     * second, and `:59.6` would answer 60 — not a second of any
     * minute. A whole-second part therefore truncates first; every
     * other whole part is integral already, and `epoch` keeps its
     * fraction by design.
     */
    private emitExtract(node: ExtractNode, emission: StatementEmission): void
    {
        const field = ClosedVocabulary.require(DatePartField, node.field, "date part");
        const castTypeName = PostgresQueryGrammar.keywordFor(PostgresQueryGrammar.EXTRACT_CASTS, field, "date part");
        const truncatesFraction = field === DatePartField.Second;

        emission.write(`${truncatesFraction ? "floor(" : ""}extract(${field} from `);
        this.emitExpression(node.expression, emission);
        emission.write(`)${truncatesFraction ? ")" : ""}::${castTypeName}`);
    }

    private emitExcluded(column: string, emission: StatementEmission): void
    {
        if (emission.scopes.allowsExcluded === false)
        {
            throw new QueryBuildError("excluded() is only meaningful inside an on conflict … do update arm");
        }

        emission.write(`excluded.${emission.identifier(column)}`);
    }

    private emitMergeAction(emission: StatementEmission): void
    {
        if (emission.scopes.allowsMergeAction === false)
        {
            throw new QueryBuildError("mergeAction() is only meaningful in a merge's returning()");
        }

        emission.write("merge_action()");
    }

    /** The one escape hatch: the fragment is walked by the shared splicer over this statement's sink, so its binds continue the numbering. */
    private emitSqlFragment(node: SqlFragmentNode, emission: StatementEmission): void
    {
        this.splicer.splice(node.fragment, emission.sink);
    }

    // ------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------

    /**
     * Refuses, with `QueryBuildError`, a statement binding more
     * parameters than one statement can carry — every parameter it
     * binds, its WITH clause's and an upsert arm's included. Sent, its
     * parameter count would reach the server wrapped, and the server's
     * refusal would read as a lost connection; refused as it compiles,
     * nothing is sent. A builder spliced into a tagged template is not
     * counted here: its binds join the template's own.
     */
    private requireParametersWithinLimit(parameterCount: number): void
    {
        const maximumParameterCount = this.dialect.maximumBindParameters;

        if (parameterCount > maximumParameterCount)
        {
            throw new QueryBuildError(
                `the statement binds ${parameterCount} parameters, more than the ${maximumParameterCount} one PostgreSQL ` +
                `statement can carry; split it into several statements of at most ${maximumParameterCount} parameters each`
            );
        }
    }

    private finish(sink: SpliceSink, statement: StatementNode): CompiledStatement
    {
        const text = sink.textPieces.join("");

        // The same scan the tagged compiler runs: builder statements
        // never dirty a session themselves, but a fragment could carry a
        // `set`, and the scan is what keeps the release hygiene honest.
        return {
            text,
            parameters: sink.parameters,
            dirtiesSessionState: new SqlLexer(text).scan().dirtiesSessionState,
            ...(sink.declaredLock !== null && PostgresQueryGrammar.lockNeedsTransaction(statement)
                ? { declaredLock: sink.declaredLock }
                : {}),
            ...(sink.encryptedParameters.length > 0 ? { encryptedParameters: sink.encryptedParameters } : {}),
        };
    }

    /**
     * Whether a lock written anywhere in the statement would be released
     * at statement end with nothing done under it: yes for a read (a
     * select or set operation, however deeply the lock nests); no for a
     * write, whose own statement spans the lock; and for an explain
     * only under `analyze`, the one form that executes.
     */
    private static lockNeedsTransaction(statement: StatementNode): boolean
    {
        if (statement.kind === "explain")
        {
            return statement.analyze && PostgresQueryGrammar.lockNeedsTransaction(statement.statement);
        }

        return statement.kind === "select" || statement.kind === "set_operation";
    }

    private static freshSink(): SpliceSink
    {
        return { textPieces: [], parameters: [], declaredLock: null, encryptedParameters: [] };
    }

    private static toProjectionMap(emitted: EmittedProjection): ProjectionMap
    {
        return new ProjectionMap(
            emitted.shape,
            emitted.items.map((item) => ({
                alias: item.alias,
                path: item.path,
                family: item.family,
                decode: item.decode,
                hidden: item.hidden,
                ...(item.encryption === undefined ? {} : { encryption: item.encryption }),
                ...(item.dimensions === undefined ? {} : { dimensions: item.dimensions }),
            })),
            emitted.sources
        );
    }

    private static isRead(statement: SelectStatementNode | SetOperationNode | WriteStatementNode): statement is SelectStatementNode | SetOperationNode
    {
        return statement.kind === "select" || statement.kind === "set_operation";
    }

    private static emittedItemFor(item: ProjectionItemNode, index: number, aliasing: ProjectionAliasing): EmittedItem
    {
        return {
            node: item.expression,
            alias: PostgresQueryGrammar.aliasFor(aliasing, index, item.outputKey),
            path: [item.outputKey],
            family: item.family,
            decode: item.decode,
            hidden: item.hidden,
            ...(item.encryption === undefined ? {} : { encryption: item.encryption }),
            ...(item.dimensions === undefined ? {} : { dimensions: item.dimensions }),
        };
    }

    private static aliasFor(aliasing: ProjectionAliasing, index: number, outputKey: string): string
    {
        return aliasing === ProjectionAliasing.Internal ? `c${index}` : outputKey;
    }

    /**
     * The count statement: inline when the count is a plain filter over
     * the sources — projection, ordering and windows dropped — and a
     * `count(*)` over the whole statement as a subquery when distinct,
     * grouping, having, limits or a set operation change what one row
     * is, or when a lock is declared: the lock is KEPT, inside the
     * wrapped statement, because Postgres refuses a locking clause
     * beside an aggregate and the caller asked for the rows to be held.
     * A WITH clause that writes is lifted onto the wrapping count, the
     * top of the statement, where Postgres runs it.
     */
    private static countStatementFor(statement: SelectStatementNode | SetOperationNode, countArgument: ExpressionNode | null): SelectStatementNode
    {
        const countItem: ProjectionItemNode = {
            kind: "projection_item",
            expression: {
                kind: "aggregate",
                name: AggregateName.Count,
                arguments: countArgument === null ? [] : [countArgument],
                distinct: false,
                filter: null,
            },
            outputKey: "count",
            family: ColumnFamily.Numeric,
            decode: DeclaredDecode.Number,
            hidden: false,
        };

        if (statement.kind === "select" && PostgresQueryGrammar.countsInline(statement))
        {
            return { ...statement, distinct: null, projection: [countItem], windows: [], orderBy: [], limit: null, offset: null, lock: null };
        }

        if (countArgument !== null)
        {
            throw new QueryBuildError(
                "count(expression) needs a query without distinct, grouping, having, limits, locks or set operations — " +
                "those are counted as a whole with count()"
            );
        }

        const counted = PostgresQueryGrammar.liftWritingWith(statement);

        return {
            kind: "select",
            with: counted.withNode,
            distinct: null,
            projection: [countItem],
            from: { kind: "subquery_source", statement: counted.statement, alias: PostgresQueryGrammar.COUNT_WRAPPER_ALIAS },
            joins: [],
            where: null,
            groupBy: [],
            having: null,
            windows: [],
            orderBy: [],
            limit: null,
            offset: null,
            lock: null,
        };
    }

    /** Inline `count(*)` keeps the statement's own clauses; a lock is wrapped too, because Postgres refuses a locking clause beside an aggregate. */
    private static countsInline(statement: SelectStatementNode): boolean
    {
        return statement.distinct === null
            && statement.groupBy.length === 0
            && statement.having === null
            && statement.limit === null
            && statement.offset === null
            && statement.lock === null;
    }

    /**
     * `select exists (statement)`, the existence test, with a WITH
     * clause that writes lifted onto it, the top of the statement, where
     * Postgres runs it.
     */
    private static existsStatementFor(statement: SelectStatementNode | SetOperationNode, negated: boolean): SelectStatementNode
    {
        const tested = PostgresQueryGrammar.liftWritingWith(statement);

        return {
            kind: "select",
            with: tested.withNode,
            distinct: null,
            projection: [{
                kind: "projection_item",
                expression: { kind: "exists", statement: tested.statement, negated },
                outputKey: negated ? "notExists" : "exists",
                family: ColumnFamily.Boolean,
                decode: DeclaredDecode.None,
                hidden: false,
            }],
            from: null,
            joins: [],
            where: null,
            groupBy: [],
            having: null,
            windows: [],
            orderBy: [],
            limit: null,
            offset: null,
            lock: null,
        };
    }

    /**
     * A statement the grammar wraps, split from its WITH clause when the
     * clause writes, so the wrapper can carry it at the top of the
     * statement; a read-only clause stays where the statement put it.
     */
    private static liftWritingWith<WrappedStatement extends SelectStatementNode | SetOperationNode>(
        statement: WrappedStatement
    ): { readonly withNode: WithNode | null; readonly statement: WrappedStatement }
    {
        if (PostgresQueryGrammar.withClauseWrites(statement) === false)
        {
            return { withNode: null, statement: statement };
        }

        return { withNode: statement.with, statement: { ...statement, with: null } };
    }

    /** Whether a statement's own WITH clause holds an INSERT, UPDATE, DELETE or MERGE. */
    private static withClauseWrites(statement: SelectStatementNode | SetOperationNode | WriteStatementNode): boolean
    {
        return (statement.with?.ctes ?? []).some((cte) => PostgresQueryGrammar.isRead(cte.statement) === false);
    }

    private static sourceAliasesOf(node: SelectStatementNode): readonly string[]
    {
        return [
            ...(node.from === null ? [] : [node.from.alias]),
            ...node.joins.map((join) => join.source.alias),
        ];
    }

    /**
     * Nullability by join kind, source by source: `left` makes the joined
     * source nullable, `right` every source before it, `full` all of
     * them; `inner` and `cross` add a non-nullable source.
     */
    private static sourceNullabilityOf(node: SelectStatementNode): readonly boolean[]
    {
        const nullability: boolean[] = [false];

        for (const join of node.joins)
        {
            const kind = ClosedVocabulary.require(JoinKind, join.joinKind, "join kind");

            switch (kind)
            {
                case JoinKind.Left:
                    nullability.push(true);
                    break;
                case JoinKind.Right:
                    nullability.fill(true);
                    nullability.push(false);
                    break;
                case JoinKind.Full:
                    nullability.fill(true);
                    nullability.push(true);
                    break;
                case JoinKind.Inner:
                case JoinKind.Cross:
                    nullability.push(false);
                    break;
                default:
                    PostgresQueryGrammar.unknownMember(kind, "join kind");
            }
        }

        return nullability;
    }

    /** The properties whose cells decide a nested source's presence: its primary key when it declares one, every column otherwise. */
    private static keyPropertiesOf(source: SourceNode, columns: readonly OutputColumn[]): readonly string[]
    {
        if (source.kind === "table" && source.primaryKey.length > 0)
        {
            return source.primaryKey;
        }

        return columns.map((column) => column.key);
    }

    private outputColumnsOf(source: SourceNode, emission: StatementEmission): readonly OutputColumn[]
    {
        switch (source.kind)
        {
            case "table":
                return source.columns.map((column) => ({
                    key: column.property,
                    sqlName: column.column,
                    family: column.family,
                    decode: column.decode,
                    ...(column.encryption === undefined ? {} : { encryption: column.encryption }),
                    ...(column.dimensions === undefined ? {} : { dimensions: column.dimensions }),
                }));
            case "subquery_source": {
                // A source naming a declared CTE exposes the DECLARATION's
                // columns — a recursive query's self reference carries the
                // base statement, and an explicit column list renames.
                const cte = this.declaredCteFor(source, emission);

                return cte === null ? this.outputColumnsOfStatement(source.statement, emission) : this.outputColumnsOfCte(cte, emission);
            }
            case "values":
                return source.columns.map((column) => ({
                    key: column.name,
                    sqlName: column.name,
                    family: column.family,
                    decode: column.decode,
                    ...(column.dimensions === undefined ? {} : { dimensions: column.dimensions }),
                }));
            default:
                return PostgresQueryGrammar.unknownMember(source, "source");
        }
    }

    /**
     * What a statement exposes as a row source: its visible projection
     * items, aliased by output key when it is emitted nested — or, with
     * nothing selected over one source, that source's columns under
     * their keys. A joined query with nothing selected has a nested
     * shape and no row to expose.
     */
    private outputColumnsOfStatement(
        statement: SelectStatementNode | SetOperationNode | WriteStatementNode,
        emission: StatementEmission
    ): readonly OutputColumn[]
    {
        if (statement.kind === "set_operation")
        {
            return this.outputColumnsOfStatement(statement.left, emission);
        }

        if (statement.kind !== "select")
        {
            // A data-modifying query exposes what it returns — and
            // nothing without a returning clause.
            if (statement.returning === null)
            {
                throw new QueryBuildError("a data-modifying named query needs a returning clause to expose a row — add returning()");
            }

            return statement.returning
                .filter((item) => item.hidden === false)
                .map((item) => ({
                    key: item.outputKey,
                    sqlName: item.outputKey,
                    family: item.family,
                    decode: item.decode,
                    ...(item.encryption === undefined ? {} : { encryption: item.encryption }),
                    ...(item.dimensions === undefined ? {} : { dimensions: item.dimensions }),
                }));
        }

        if (statement.projection !== null)
        {
            return statement.projection
                .filter((item) => item.hidden === false)
                .map((item) => ({
                    key: item.outputKey,
                    sqlName: item.outputKey,
                    family: item.family,
                    decode: item.decode,
                    ...(item.encryption === undefined ? {} : { encryption: item.encryption }),
                    ...(item.dimensions === undefined ? {} : { dimensions: item.dimensions }),
                }));
        }

        if (statement.joins.length > 0)
        {
            throw new QueryBuildError(
                "a joined query with nothing selected has a nested shape and no row to expose — select the columns it should expose"
            );
        }

        if (statement.from === null)
        {
            throw new QueryBuildError("a select with no source needs an explicit projection");
        }

        return this.outputColumnsOf(statement.from, emission).map((column) => ({ ...column, sqlName: column.key }));
    }

    /**
     * The CTE a subquery source stands for when an enclosing `with`
     * declares its alias: the declaration itself (the same statement
     * object — `with(active).from(active)`), or a recursive query's
     * self reference, which carries the base member of the union it
     * names. A DIFFERENT query under a declared name is refused rather
     * than silently replaced by the declaration; `null` when no
     * enclosing `with` declares the alias and the source inlines.
     */
    private declaredCteFor(source: SubquerySourceNode, emission: StatementEmission): CteNode | null
    {
        const cte = emission.scopes.cteNamed(source.alias);

        if (cte === null)
        {
            return null;
        }

        const isDeclaration = cte.statement === source.statement;
        const isRecursiveSelfReference = cte.recursive && cte.statement.kind === "set_operation" && cte.statement.left === source.statement;

        if (isDeclaration || isRecursiveSelfReference)
        {
            return cte;
        }

        throw new QueryBuildError(
            `the source '${source.alias}' shadows the with-clause member '${source.alias}' but is a different query — ` +
            "reference the named query with() declared, or alias the source differently"
        );
    }

    private outputColumnsOfCte(cte: CteNode, emission: StatementEmission): readonly OutputColumn[]
    {
        const columns = this.outputColumnsOfStatement(cte.statement, emission);

        if (cte.columnNames === null)
        {
            return columns;
        }

        if (cte.columnNames.length !== columns.length)
        {
            throw new QueryBuildError(
                `the named query '${cte.name}' declares ${cte.columnNames.length} column name(s) for ${columns.length} selected column(s)`
            );
        }

        return columns.map((column, index) => ({ ...column, key: cte.columnNames?.[index] ?? column.key, sqlName: cte.columnNames?.[index] ?? column.sqlName }));
    }

    private qualifiedTableName(table: TableSourceNode, emission: StatementEmission): string
    {
        return table.schema === null
            ? emission.identifier(table.name)
            : `${emission.identifier(table.schema)}.${emission.identifier(table.name)}`;
    }

    /** A cast target's text: a user-defined type escapes as an identifier (schema-qualified when declared under one); a built-in name is emitted bare. */
    private typeText(type: SqlTypeNode, emission: StatementEmission): string
    {
        const baseName = type.isUserDefined
            ? (
                type.schemaName === null
                    ? emission.identifier(type.typeName)
                    : `${emission.identifier(type.schemaName)}.${emission.identifier(type.typeName)}`
            )
            : PostgresQueryGrammar.requireBuiltInTypeName(type.typeName);

        return type.isArray ? `${baseName}[]` : baseName;
    }

    private static requireBuiltInTypeName(typeName: string): string
    {
        if (PostgresQueryGrammar.BUILT_IN_TYPE_PATTERN.test(typeName) === false)
        {
            throw new QueryBuildError(
                `'${typeName}' is not a type name the grammar can emit — a built-in type is a lowercase identifier; a user-defined type escapes as an identifier`
            );
        }

        return typeName;
    }

    private emitSeparated<Item>(
        items: readonly Item[],
        separator: string,
        emitItem: (item: Item, index: number) => void,
        emission: StatementEmission
    ): void
    {
        items.forEach((item, index) =>
        {
            if (index > 0)
            {
                emission.write(separator);
            }

            emitItem(item, index);
        });
    }

    /**
     * Fail-closed keyword lookup over an own-property table: an inherited
     * key ("constructor", "__proto__") would resolve through
     * `Object.prototype` and turn into garbage text — the dialect's own
     * rule for its isolation keywords.
     */
    private static keywordFor<Key extends string, Keyword>(table: Readonly<Record<Key, Keyword>>, key: Key, what: string): Keyword
    {
        if (Object.hasOwn(table, key) === false)
        {
            throw new QueryBuildError(`'${String(key)}' is not a ${what} the grammar can emit`);
        }

        return table[key];
    }

    /** A window specification, name, frame or bound is structure inside a window call, never an expression of its own. */
    private static refuseStructuralNode(kind: string): never
    {
        throw new QueryBuildError(`a '${kind}' node is part of a window call and cannot stand as an expression`);
    }

    private static unknownMember(value: never, what: string): never
    {
        throw new QueryBuildError(`unknown ${what} '${String(value)}'`);
    }
}
