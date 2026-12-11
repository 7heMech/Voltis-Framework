import { ControlCharacterSanitiser } from "#voltis/modules/Console/Io/ControlCharacterSanitiser";
import { ExplainPlanParser } from "#voltis/modules/Database/Query/Execution/ExplainPlanParser";
import { LogicalOperator } from "#voltis/modules/Database/Query/Ast/LogicalOperator";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { SingleValueExtractor } from "#voltis/modules/Database/Internal/SingleValueExtractor";
import { StatementNature } from "#voltis/modules/Database/Query/Builders/Internal/StatementNature";
import { ConnectionSide } from "#voltis/modules/Database/Types/ConnectionSide";
import type { CompiledQuery } from "#voltis/modules/Database/Query/Execution/Types/CompiledQuery";
import type { CompiledStatement } from "#voltis/modules/Database/Types/CompiledStatement";
import type { CompileOptions } from "#voltis/modules/Database/Query/Grammar/Types/CompileOptions";
import type { ExplainOptions } from "#voltis/modules/Database/Query/Execution/Types/ExplainOptions";
import type { ExpressionNode } from "#voltis/modules/Database/Query/Ast/ExpressionNode";
import type { ExplainPlan } from "#voltis/modules/Database/Query/Execution/Types/ExplainPlan";
import type { QueryBuilderDependencies } from "#voltis/modules/Database/Query/Builders/Types/QueryBuilderDependencies";
import type { StatementNode } from "#voltis/modules/Database/Query/Ast/StatementNode";

/**
 * What every builder shares: the debugging and explain surface over
 * its compiled statement. `toSql()` is the bound form the framework
 * itself logs the text of; `toDebugSql()` renders the values as SQL
 * literals for the developer's eyes — never executed, never logged by
 * the framework. `dump()` writes the statement as the module's own
 * logs carry it — placeholders plus a parameter count, safe to leave
 * anywhere — and `dumpDebugSql()` writes the rendered form; both go
 * to stderr through the console sanitiser or to a sink, and return
 * the builder so it sits in a chain. `explain()` runs
 * `EXPLAIN (FORMAT JSON)` and parses the plan.
 */
export abstract class StatementBuilder
{
    protected constructor(protected readonly dependencies: QueryBuilderDependencies) {}

    /** The compiled statement: text with `$n` placeholders and the parameter array — safe to log. */
    public toSql(): CompiledStatement
    {
        return this.compile().statement;
    }

    /** The statement with its values rendered as SQL literals — readable, pasteable into psql, never executed and never logged by the framework. */
    public toDebugSql(): string
    {
        return this.dependencies.services.debugRenderer.render(this.toSql());
    }

    /**
     * Writes the statement as the module's own logs carry it — the text
     * with its `$n` placeholders, then a parameter COUNT line — to
     * stderr, or hands it to `sink`; returns the builder unchanged so
     * it sits in a chain. No value ever appears, so a call left behind
     * leaks nothing the slow-query log would not. `dumpDebugSql()` is
     * the deliberate form that renders the values.
     */
    public dump(sink?: (sql: string) => void): this
    {
        const compiled = this.toSql();

        return this.writeDump(`${compiled.text}\n-- parameters: ${compiled.parameters.length}`, sink);
    }

    /**
     * Writes `toDebugSql()` — the statement with its VALUES rendered as
     * SQL literals — to stderr, or hands it to `sink`; returns the
     * builder unchanged. A developer's debugging aid outside the log
     * system, usable in any environment: the method's own name is what
     * a code review greps for.
     */
    public dumpDebugSql(sink?: (sql: string) => void): this
    {
        return this.writeDump(this.toDebugSql(), sink);
    }

    /** Statement text is outside-the-process text (identifiers, rendered values), so the stderr write goes through the console sanitiser; a sink is the caller's own choice of destination. */
    private writeDump(text: string, sink: ((sql: string) => void) | undefined): this
    {
        if (sink !== undefined)
        {
            sink(text);
        }
        else
        {
            process.stderr.write(`${ControlCharacterSanitiser.sanitiseMultiline(text)}\n`);
        }

        return this;
    }

    /**
     * `EXPLAIN (FORMAT JSON …)` over the statement, parsed. Plans are
     * free everywhere. Executing for actual timings is an explicit ask:
     * `analyze` on a read, `analyzeAndWrite` on a write — the write is
     * performed for real, so it is never the default and the two options
     * name different things. A locking read analysed outside a
     * transaction is refused exactly as its `get()` would be, and a
     * write's own execution guard runs before it is analysed.
     */
    public async explain(options: ExplainOptions = {}): Promise<ExplainPlan>
    {
        const statement = this.statementNode();

        if (statement.kind === "explain")
        {
            throw new QueryBuildError("a statement cannot explain an explain");
        }

        const analyze = options.analyze ?? false;
        const analyzeAndWrite = options.analyzeAndWrite ?? false;
        const isRead = StatementNature.of(statement) === ConnectionSide.Read;

        if (analyze && analyzeAndWrite)
        {
            throw new QueryBuildError("explain() takes analyze or analyzeAndWrite, never both — analyze is a read's option, analyzeAndWrite a write's");
        }

        if (analyze && isRead === false)
        {
            throw new QueryBuildError(
                "explain({ analyze: true }) would perform this write behind a debugging verb — opt in with explain({ analyzeAndWrite: true }), " +
                "inside a transaction you roll back when the plan is all you want"
            );
        }

        if (analyzeAndWrite && isRead)
        {
            throw new QueryBuildError("explain({ analyzeAndWrite: true }) is a write's option — a read performs no write; ask for analyze");
        }

        const executes = analyze || analyzeAndWrite;

        if (executes)
        {
            this.assertSafeToExecute();
        }

        const compiled = this.dependencies.services.grammar.compile({
            kind: "explain",
            statement,
            analyze: executes,
            buffers: options.buffers ?? false,
            verbose: options.verbose ?? false,
        }, this.compileOptions());
        const result = await this.dependencies.target.execute(compiled.statement, this.nature);

        return ExplainPlanParser.parse(SingleValueExtractor.extract(result, compiled.statement.text));
    }

    protected abstract compile(): CompiledQuery;

    /**
     * What every compilation of this builder's statement is told: the
     * time its writes stamp their tables' timestamps with — the framework
     * clock read now, so a builder that runs twice stamps two times.
     */
    protected compileOptions(): CompileOptions
    {
        return { statementTime: this.dependencies.services.statementClock() };
    }

    protected abstract statementNode(): StatementNode;

    /** The routing nature the builder declares — read from the statement node it built, never from its SQL text. */
    protected get nature(): ConnectionSide
    {
        return StatementNature.of(this.statementNode());
    }

    /**
     * Runs before the statement executes — never before it is merely
     * compiled, so inspection stays free. A read has nothing to guard;
     * an update or delete refuses to touch every row unless told to.
     */
    protected assertSafeToExecute(): void
    {
        // Nothing to guard on the base statement.
    }

    /**
     * AND-chains a condition onto an existing predicate, flattening a
     * same-operator `and` so the tree stays one level deep. Public
     * because the keyset walks build their own statement nodes beside
     * the builders and must narrow a query's `where` by exactly these
     * rules — one owner for predicate conjunction, not two.
     */
    public static conjoin(existing: ExpressionNode | null, addition: ExpressionNode): ExpressionNode
    {
        if (existing === null)
        {
            return addition;
        }

        const operandsOf = (node: ExpressionNode): readonly ExpressionNode[] =>
            node.kind === "logical" && node.operator === LogicalOperator.And ? node.operands : [node];

        return { kind: "logical", operator: LogicalOperator.And, operands: [...operandsOf(existing), ...operandsOf(addition)] };
    }
}
