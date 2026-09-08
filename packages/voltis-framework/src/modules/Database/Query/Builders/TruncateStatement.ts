import { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { StatementBuilder } from "@voltis/modules/Database/Query/Builders/StatementBuilder";
import type { CompiledQuery } from "@voltis/modules/Database/Query/Execution/Types/CompiledQuery";
import type { ExplainPlan } from "@voltis/modules/Database/Query/Execution/Types/ExplainPlan";
import type { QueryBuilderDependencies } from "@voltis/modules/Database/Query/Builders/Types/QueryBuilderDependencies";
import type { StatementNode, TruncateStatementNode } from "@voltis/modules/Database/Query/Ast/StatementNode";
import type { TruncateOptions } from "@voltis/modules/Database/Query/Builders/Types/TruncateOptions";
import type { WriteTarget } from "@voltis/modules/Database/Query/Builders/Types/WriteScope";

/**
 * `truncate(table, options)`: write-natured, no `where` to guard, the
 * option names the Postgres keywords. It reports no row count and
 * Postgres plans no `TRUNCATE`, so `execute()` resolves to nothing and
 * `explain()` is refused.
 */
export class TruncateStatement extends StatementBuilder
{
    public readonly node: TruncateStatementNode;

    public constructor(dependencies: QueryBuilderDependencies, target: WriteTarget, options: TruncateOptions)
    {
        super(dependencies);
        this.node = {
            kind: "truncate",
            tables: [target.$toSourceNode()],
            restartIdentity: options.restartIdentity ?? false,
            cascade: options.cascade ?? false,
        };
    }

    public async execute(): Promise<void>
    {
        await this.dependencies.target.execute(this.compile().statement, this.nature);
    }

    public override explain(): Promise<ExplainPlan>
    {
        throw new QueryBuildError("a truncate cannot be explained — Postgres plans no TRUNCATE");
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
}
