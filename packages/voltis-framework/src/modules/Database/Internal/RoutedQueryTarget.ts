import type { CompiledStatement } from "@voltis/modules/Database/Types/CompiledStatement";
import type { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import type { DriverQueryResult } from "@voltis/modules/Database/Types/DriverQueryResult";
import type { QueryTarget } from "@voltis/modules/Database/Query/Execution/QueryTarget";

/**
 * The connection's `QueryTarget`: every builder statement goes through
 * the connection's own routed execution — the ambient transaction
 * first, then the declared-lock refusal, then the router with the
 * view's pin — so `runRouted` stays the one routing choke point and a
 * pinned view's builders carry its pin, because each view builds its
 * own adapter over its own bound method.
 */
export class RoutedQueryTarget implements QueryTarget
{
    public constructor(
        public readonly connectionName: string,
        private readonly runRouted: (naturalSide: ConnectionSide, statement: CompiledStatement) => Promise<DriverQueryResult>
    )
    {
    }

    public async execute(statement: CompiledStatement, naturalSide: ConnectionSide): Promise<DriverQueryResult>
    {
        return await this.runRouted(naturalSide, statement);
    }
}
