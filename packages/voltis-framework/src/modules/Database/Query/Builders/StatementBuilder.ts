import { ControlCharacterSanitiser } from "@voltis/modules/Console/Io/ControlCharacterSanitiser";
import { ExplainPlanParser } from "@voltis/modules/Database/Query/Execution/ExplainPlanParser";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { SingleValueExtractor } from "@voltis/modules/Database/Internal/SingleValueExtractor";
import type { CompiledQuery } from "@voltis/modules/Database/Query/Execution/Types/CompiledQuery";
import type { CompiledStatement } from "@voltis/modules/Database/Types/CompiledStatement";
import type { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import type { ExplainOptions } from "@voltis/modules/Database/Query/Execution/Types/ExplainOptions";
import type { ExplainPlan } from "@voltis/modules/Database/Query/Execution/Types/ExplainPlan";
import type { QueryBuilderDependencies } from "@voltis/modules/Database/Query/Builders/Types/QueryBuilderDependencies";
import type { StatementNode } from "@voltis/modules/Database/Query/Ast/StatementNode";

/**
 * What every builder shares: the debugging and explain surface over
 * its compiled statement. `toSql()` is the bound form the framework
 * itself logs the text of; `toDebugSql()` renders the values as SQL
 * literals for the developer's eyes — never executed, never logged by
 * the framework; `dump()` writes that form to stderr through the
 * console sanitiser (rendered values are outside-the-process text) or
 * hands it to a sink, and returns the builder so it sits in a chain;
 * `explain()` runs `EXPLAIN (FORMAT JSON)` and parses the plan.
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
     * Writes `toDebugSql()` to stderr — or hands it to `sink` — and
     * returns the builder unchanged. Rendered values are outside-the-
     * process text, so the stderr write goes through the console
     * sanitiser; routing the string into the logging system is the
     * sink's explicit call, never the framework's.
     */
    public dump(sink?: (sql: string) => void): this
    {
        const debugSql = this.toDebugSql();

        if (sink !== undefined)
        {
            sink(debugSql);
        }
        else
        {
            process.stderr.write(`${ControlCharacterSanitiser.sanitiseMultiline(debugSql)}\n`);
        }

        return this;
    }

    /**
     * `EXPLAIN (FORMAT JSON …)` over the statement, parsed. `analyze`
     * executes the statement, so it is allowed on a read only — a
     * write would be performed behind a debugging verb — and a locking
     * read analysed outside a transaction is refused exactly as its
     * `get()` would be. Without `analyze` nothing runs, so the plan of
     * a locking read is free to inspect anywhere.
     */
    public async explain(options: ExplainOptions = {}): Promise<ExplainPlan>
    {
        const statement = this.statementNode();

        if (statement.kind === "explain")
        {
            throw new QueryBuildError("a statement cannot explain an explain");
        }

        const analyze = options.analyze ?? false;

        if (analyze && statement.kind !== "select" && statement.kind !== "set_operation")
        {
            throw new QueryBuildError(
                "explain({ analyze: true }) would execute the statement — only a read may be analysed; explain the write without analyze"
            );
        }

        const compiled = this.dependencies.services.grammar.compile({
            kind: "explain",
            statement,
            analyze,
            buffers: options.buffers ?? false,
            verbose: options.verbose ?? false,
        });
        const result = await this.dependencies.target.execute(compiled.statement, this.nature);

        return ExplainPlanParser.parse(SingleValueExtractor.extract(result, compiled.statement.text));
    }

    protected abstract compile(): CompiledQuery;

    protected abstract statementNode(): StatementNode;

    /** The builder's declared routing nature: a select reads, a locking select and every write write. */
    protected abstract get nature(): ConnectionSide;
}
