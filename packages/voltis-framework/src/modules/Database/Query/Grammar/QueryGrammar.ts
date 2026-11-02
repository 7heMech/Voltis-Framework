import type { CompileOptions } from "@voltis/modules/Database/Query/Grammar/Types/CompileOptions";
import type { CompiledQuery } from "@voltis/modules/Database/Query/Execution/Types/CompiledQuery";
import type { CompiledStatement } from "@voltis/modules/Database/Types/CompiledStatement";
import type { ExpressionNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";
import type { SelectStatementNode, SetOperationNode, StatementNode } from "@voltis/modules/Database/Query/Ast/StatementNode";
import type { SourceNode } from "@voltis/modules/Database/Query/Ast/SourceNode";
import type { SpliceSink } from "@voltis/modules/Database/Sql/Types/SpliceSink";
import type { SqlDialect } from "@voltis/modules/Database/Sql/SqlDialect";
import type { Instant } from "@voltis/modules/DateTime/Instant";

/**
 * The grammar seam: a statement AST in, a `CompiledStatement` and its
 * projection map out, through the dialect's placeholders and identifier
 * escaping — pure, no I/O. Keyed by the same dialect identity as the
 * compilers and constructed beside it. `PostgresQueryGrammar` is the
 * one implementation; a future MySQL grammar refuses what it cannot
 * express with a loud `QueryBuildError` at compile time rather than
 * emitting something else.
 */
export interface QueryGrammar
{
    readonly dialect: SqlDialect;

    /**
     * Compiles a whole statement (an `explain` included) for execution —
     * internal projection aliases, the map beside the text. Refused with
     * `QueryBuildError` when it binds more parameters than one statement
     * of the dialect can carry (`SqlDialect.maximumBindParameters`).
     */
    compile(statement: StatementNode, options?: CompileOptions): CompiledQuery;

    /**
     * `select count(*)` over a select — inline when the count is a plain
     * filter over the sources, wrapped as a subquery when distinct,
     * grouping, having, limits or a set operation change what a row
     * is. The projection and ordering are dropped either way.
     */
    compileCount(statement: SelectStatementNode | SetOperationNode, countArgument: ExpressionNode | null, options?: CompileOptions): CompiledQuery;

    /** `select exists (…)` / `select not exists (…)` over a select. */
    compileExists(statement: SelectStatementNode | SetOperationNode, negated: boolean, options?: CompileOptions): CompiledQuery;

    /** One expression as text plus binds — restricted to `outerScope` when given, unrestricted otherwise. */
    compileExpression(expression: ExpressionNode, options?: CompileOptions): CompiledStatement;

    /** Writes a statement into a sink shared with an enclosing template — output-key aliases, binds continuing the sink's numbering. */
    spliceStatement(statement: StatementNode, sink: SpliceSink, statementTime?: Instant | null): void;

    /** Writes one expression into a shared sink; the enclosing text defines the sources, so no scope is checked. */
    spliceExpression(expression: ExpressionNode, sink: SpliceSink): void;

    /** Writes one row source — a table under its alias, an inlined named query, a values list — into a shared sink. */
    spliceSource(source: SourceNode, sink: SpliceSink): void;
}
