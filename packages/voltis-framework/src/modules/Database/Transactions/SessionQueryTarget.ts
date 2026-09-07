import type { CompiledStatement } from "@voltis/modules/Database/Types/CompiledStatement";
import type { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import type { DriverQueryResult } from "@voltis/modules/Database/Types/DriverQueryResult";
import type { QueryTarget } from "@voltis/modules/Database/Query/Execution/QueryTarget";

/**
 * The transaction handle's `QueryTarget`: every builder statement runs
 * on the session's one connection through the handle's guarded
 * statement execution — the same serialised queue, aborted and settled
 * guards, and slow-statement reporting every handle statement gets.
 * The nature is irrelevant on a session (one connection, one side),
 * and a lock the statement carries needs no refusal here: the session
 * IS the transaction.
 */
export class SessionQueryTarget implements QueryTarget
{
    public constructor(
        public readonly connectionName: string,
        private readonly executeUserStatement: (statement: CompiledStatement) => Promise<DriverQueryResult>
    )
    {
    }

    public async execute(statement: CompiledStatement, _naturalSide: ConnectionSide): Promise<DriverQueryResult>
    {
        return await this.executeUserStatement(statement);
    }
}
